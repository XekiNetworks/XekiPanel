import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { RegistrationTokenCreated } from '@xekipanel/protocol';
import type { Socket } from 'socket.io-client';
import {
  apiJson,
  connectAgent,
  emitAck,
  loginAsAdmin,
  startHarness,
  waitForConnect,
  type AgentAck,
  type TestHarness,
} from './helpers.js';

type RpcHandler = (method: string, params: Record<string, unknown>) => unknown;
type RpcCall = { method: string; params: Record<string, unknown> };

interface RegisteredNode {
  adminToken: string;
  nodeId: string;
  agent: Socket;
  calls: RpcCall[];
}

const overview = {
  backend: 'openrc',
  available: true,
  reason: '',
  superviseDaemon: true,
  services: [
    {
      name: 'nginx',
      description: '',
      status: 'started',
      source: 'system',
      runlevels: ['default'],
      customName: null,
    },
    {
      name: 'xekipanel-worker',
      description: 'test worker',
      status: 'stopped',
      source: 'custom',
      runlevels: ['default'],
      customName: 'worker',
    },
  ],
  total: 2,
};

const definition = {
  name: 'worker',
  description: 'test worker',
  command: '/usr/bin/demo',
  args: ['--port', '8080'],
  workingDirectory: '',
  user: 'root',
  environment: { APP_ENV: 'prod' },
  autoRestart: true,
  restartDelaySeconds: 3,
};

function registerPayload(hostname: string) {
  return {
    name: hostname,
    agentVersion: 'test-services-1.0.0',
    systemInfo: {
      hostname,
      os: 'Alpine Linux',
      kernel: '6.8.0-test',
      arch: 'amd64',
      cpuModel: 'Test CPU',
      cpuCores: 4,
      totalMemoryBytes: 8 * 1024 ** 3,
      totalDiskBytes: 100 * 1024 ** 3,
    },
  };
}

describe('services master routes', () => {
  let h: TestHarness;

  beforeEach(async () => {
    h = await startHarness();
  });

  afterEach(async () => {
    await h.close();
  });

  async function registerNode(handler: RpcHandler): Promise<RegisteredNode> {
    const adminToken = await loginAsAdmin(h.baseUrl);
    const created = await apiJson<RegistrationTokenCreated>(h.baseUrl, '/api/nodes/registration-tokens', {
      method: 'POST',
      token: adminToken,
      body: { name: 'svc-node', group: 'svc' },
    });
    expect(created.status).toBe(200);
    const agent = connectAgent(h.baseUrl, { registrationToken: created.body.token });
    h.sockets.push(agent);
    await waitForConnect(agent);
    const ack = await emitAck<AgentAck>(agent, 'agent:register', registerPayload('svc-node'));
    expect(ack.ok).toBe(true);
    const calls: RpcCall[] = [];
    agent.on('rpc:exec', (request: { method: string; params: Record<string, unknown> }, callback: (response: unknown) => void) => {
      calls.push({ method: request.method, params: request.params });
      const result = handler(request.method, request.params) as { ok?: unknown; error?: unknown } | undefined;
      if (result && result.ok === false && result.error) callback(result);
      else callback({ ok: true, data: result });
    });
    return { adminToken, nodeId: ack.nodeId!, agent, calls };
  }

  function servicesHandler(method: string, params: Record<string, unknown>): unknown {
    switch (method) {
      case 'services.list':
        return overview;
      case 'services.action':
        return { ok: true, name: params.name, action: params.action, output: '' };
      case 'services.runlevels':
        return { ok: true, name: params.name, runlevels: params.runlevels, output: '' };
      case 'services.custom.create':
      case 'services.custom.update': {
        const def = (params.definition ?? {}) as { name?: string };
        return {
          definition: params.definition,
          serviceName: `xekipanel-${def.name ?? 'worker'}`,
          logPath: '/var/lib/xekipanel-agent/services/worker/service.log',
        };
      }
      case 'services.custom.get':
        return {
          definition,
          serviceName: 'xekipanel-worker',
          logPath: '/var/lib/xekipanel-agent/services/worker/service.log',
        };
      case 'services.custom.delete':
        return { ok: true };
      case 'services.custom.logs':
        return {
          name: params.name,
          path: '/var/lib/xekipanel-agent/services/worker/service.log',
          content: 'line1\nline2\n',
          sizeBytes: 12,
          truncated: false,
        };
      default:
        return { ok: false, error: { code: 'method_not_found', message: 'unhandled' } };
    }
  }

  it('proxies service list, actions, runlevels and custom services', async () => {
    const { adminToken, nodeId, calls } = await registerNode(servicesHandler);

    const list = await apiJson<typeof overview>(h.baseUrl, `/api/nodes/${nodeId}/services`, { token: adminToken });
    expect(list.status).toBe(200);
    expect(list.body).toEqual(overview);
    expect(calls.some((call) => call.method === 'services.list')).toBe(true);

    const action = await apiJson(h.baseUrl, `/api/nodes/${nodeId}/services/action`, {
      method: 'POST',
      token: adminToken,
      body: { name: 'nginx', action: 'restart' },
    });
    expect(action.status).toBe(200);
    expect(calls.find((call) => call.method === 'services.action')?.params).toEqual({ name: 'nginx', action: 'restart' });

    const runlevels = await apiJson(h.baseUrl, `/api/nodes/${nodeId}/services/runlevels`, {
      method: 'PUT',
      token: adminToken,
      body: { name: 'nginx', runlevels: ['boot', 'default'] },
    });
    expect(runlevels.status).toBe(200);
    expect(calls.find((call) => call.method === 'services.runlevels')?.params).toEqual({
      name: 'nginx',
      runlevels: ['boot', 'default'],
    });

    const created = await apiJson(h.baseUrl, `/api/nodes/${nodeId}/services/custom`, {
      method: 'POST',
      token: adminToken,
      body: { definition },
    });
    expect(created.status).toBe(200);
    expect(calls.find((call) => call.method === 'services.custom.create')?.params).toEqual({ definition });

    const fetched = await apiJson(h.baseUrl, `/api/nodes/${nodeId}/services/custom/worker`, { token: adminToken });
    expect(fetched.status).toBe(200);

    const updated = await apiJson(h.baseUrl, `/api/nodes/${nodeId}/services/custom/worker`, {
      method: 'PUT',
      token: adminToken,
      body: { definition: { ...definition, description: 'changed' } },
    });
    expect(updated.status).toBe(200);
    expect(calls.find((call) => call.method === 'services.custom.update')?.params).toMatchObject({
      name: 'worker',
      definition: { description: 'changed' },
    });

    const logs = await apiJson<{ content: string }>(h.baseUrl, `/api/nodes/${nodeId}/services/custom/worker/logs?lines=50`, {
      token: adminToken,
    });
    expect(logs.status).toBe(200);
    expect(logs.body.content).toBe('line1\nline2\n');
    expect(calls.find((call) => call.method === 'services.custom.logs')?.params).toEqual({ name: 'worker', lines: 50 });

    const removed = await apiJson(h.baseUrl, `/api/nodes/${nodeId}/services/custom/worker`, {
      method: 'DELETE',
      token: adminToken,
    });
    expect(removed.status).toBe(200);
    expect(calls.some((call) => call.method === 'services.custom.delete')).toBe(true);
  });

  it('validates service inputs and restricts writes to writable roles', async () => {
    const { adminToken, nodeId } = await registerNode(servicesHandler);

    const badAction = await apiJson(h.baseUrl, `/api/nodes/${nodeId}/services/action`, {
      method: 'POST',
      token: adminToken,
      body: { name: 'nginx', action: 'zap' },
    });
    expect(badAction.status).toBe(400);

    const badRunlevel = await apiJson(h.baseUrl, `/api/nodes/${nodeId}/services/runlevels`, {
      method: 'PUT',
      token: adminToken,
      body: { name: 'nginx', runlevels: ['sysinit'] },
    });
    expect(badRunlevel.status).toBe(400);

    const badName = await apiJson(h.baseUrl, `/api/nodes/${nodeId}/services/custom/Bad_Name`, { token: adminToken });
    expect(badName.status).toBe(400);

    const badCommand = await apiJson(h.baseUrl, `/api/nodes/${nodeId}/services/custom`, {
      method: 'POST',
      token: adminToken,
      body: { definition: { ...definition, command: 'relative/path' } },
    });
    expect(badCommand.status).toBe(400);

    expect((await apiJson(h.baseUrl, '/api/nodes/missing/services', { token: adminToken })).status).toBe(404);

    const createdUser = await apiJson(h.baseUrl, '/api/users', {
      method: 'POST',
      token: adminToken,
      body: { username: 'viewer-svc', password: 'ViewerPass12345', role: 'viewer' },
    });
    expect(createdUser.status).toBe(200);
    const login = await apiJson<{ token: string }>(h.baseUrl, '/api/auth/login', {
      method: 'POST',
      body: { username: 'viewer-svc', password: 'ViewerPass12345' },
    });
    expect(login.status).toBe(200);
    const viewerToken = login.body.token;

    const view = await apiJson(h.baseUrl, `/api/nodes/${nodeId}/services`, { token: viewerToken });
    expect(view.status).toBe(200);

    const write = await apiJson(h.baseUrl, `/api/nodes/${nodeId}/services/action`, {
      method: 'POST',
      token: viewerToken,
      body: { name: 'nginx', action: 'start' },
    });
    expect(write.status).toBe(403);
  });
});
