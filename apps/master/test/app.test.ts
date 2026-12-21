import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  AGENT_EVENTS,
  CLIENT_EVENTS,
  type NodeSnapshot,
  type NodeStatusEvent,
  type PortListResult,
  type PtyOpenAck,
  type RegistrationTokenCreated,
  type TelemetryUpdate,
} from '@xekipanel/protocol';
import type { Socket } from 'socket.io-client';
import {
  apiJson,
  connectAgent,
  connectClient,
  emitAck,
  loginAsAdmin,
  sampleMetrics,
  startHarness,
  waitForConnect,
  waitForConnectError,
  waitForEvent,
  type AgentAck,
  type TestHarness,
} from './helpers.js';

const REGISTER_PAYLOAD = {
  agentVersion: 'test-1.0.0',
  systemInfo: {
    hostname: 'edge-1.internal',
    os: 'Debian GNU/Linux 12',
    kernel: '6.8.0-test',
    arch: 'amd64',
    cpuModel: 'Test CPU',
    cpuCores: 4,
    totalMemoryBytes: 8 * 1024 ** 3,
    totalDiskBytes: 100 * 1024 ** 3,
  },
};

async function waitUntil(condition: () => boolean, timeoutMs = 3000): Promise<void> {
  const started = Date.now();
  while (!condition()) {
    if (Date.now() - started > timeoutMs) throw new Error('Timed out waiting for condition');
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

describe('master HTTP + Socket.IO integration', () => {
  let h: TestHarness;

  beforeEach(async () => {
    h = await startHarness();
  });

  afterEach(async () => {
    await h.close();
  });

  function track(socket: Socket): Socket {
    h.sockets.push(socket);
    return socket;
  }

  it('authenticates admins, exposes health and protects node APIs', async () => {
    expect((await apiJson(h.baseUrl, '/api/health')).status).toBe(200);
    expect((await apiJson(h.baseUrl, '/api/nodes')).status).toBe(401);

    const badLogin = await apiJson<{ error: { code: string } }>(h.baseUrl, '/api/auth/login', {
      method: 'POST',
      body: { username: 'admin', password: 'wrong-password' },
    });
    expect(badLogin.status).toBe(401);
    expect(badLogin.body.error.code).toBe('invalid_credentials');

    const token = await loginAsAdmin(h.baseUrl);
    const me = await apiJson<{ user: { username: string; role: string } }>(h.baseUrl, '/api/auth/me', { token });
    expect(me.status).toBe(200);
    expect(me.body.user).toMatchObject({ username: 'admin', role: 'admin' });

    const duplicate = await apiJson<{ error: { code: string } }>(h.baseUrl, '/api/auth/login', {
      method: 'POST',
      body: { username: 'admin', password: 'AdminPass12345' },
    });
    expect(duplicate.status).toBe(200);

    const reset = await h.ctx.authService.createAdmin('admin', 'NewAdminPass12345', { reset: true });
    expect(reset.created).toBe(false);
    expect((await apiJson(h.baseUrl, '/api/auth/me', { token })).status).toBe(200);
  });

  it('runs the full registration, telemetry, RPC, PTY and reconnect lifecycle', async () => {
    const adminToken = await loginAsAdmin(h.baseUrl);

    const created = await apiJson<RegistrationTokenCreated>(h.baseUrl, '/api/nodes/registration-tokens', {
      method: 'POST',
      token: adminToken,
      body: { name: 'edge-1', group: 'prod', region: '上海', tags: ['web', 'api'], ttlMinutes: 30 },
    });
    expect(created.status).toBe(200);
    const registration = created.body;
    expect(registration.token.length).toBeGreaterThan(30);
    expect(registration.installScriptUrl).toBe(`${h.baseUrl}/install.sh?token=${registration.token}`);
    expect(registration.installCommand).toContain(`/install.sh?token=${registration.token}`);
    expect(registration.installCommand).not.toContain('/uninstall.sh');
    expect(registration.uninstallCommand).toContain('/uninstall.sh');

    const scriptResponse = await fetch(registration.installScriptUrl);
    expect(scriptResponse.status).toBe(200);
    const script = await scriptResponse.text();
    expect(script).toContain('set -eu');
    expect(script).toContain(`MASTER_URL='${h.baseUrl}'`);
    expect(script).toContain(`REGISTRATION_TOKEN='${registration.token}'`);
    expect(script).toContain('sha256sum');
    expect(script).toContain('systemctl enable xekipanel-agent.service');
    expect(script).toContain('/etc/init.d/xekipanel-agent');
    expect(script).toContain('rc-update add xekipanel-agent default');
    expect(script).toContain('rc-service xekipanel-agent restart');
    expect(script).toContain('[services]');
    expect(script).toContain('x86_64|amd64) ARCH="amd64"');
    expect(script).toContain('aarch64|arm64) ARCH="arm64"');
    expect(script).toContain('insecure_skip_verify = false');
    expect(script).not.toContain('REGISTRATION_TOKEN="$$');

    const uninstallResponse = await fetch(`${h.baseUrl}/uninstall.sh`);
    expect(uninstallResponse.status).toBe(200);
    const uninstallScript = await uninstallResponse.text();
    expect(uninstallScript).toContain('systemctl disable --now xekipanel-agent.service');
    expect(uninstallScript).toContain('/etc/init.d/xekipanel-agent');
    expect(uninstallScript).toContain('rc-update delete');
    expect(uninstallScript).toContain('xekipanel-web');
    expect(uninstallScript).toContain('xekipanel-db-');

    expect((await fetch(`${h.baseUrl}/install.sh?token=short`)).status).toBe(400);
    expect((await fetch(`${h.baseUrl}/install.sh?token=${'x'.repeat(43)}`)).status).toBe(410);
    expect((await fetch(`${h.baseUrl}/downloads/xekipanel-agent-linux-amd64`)).status).toBe(404);
    expect((await fetch(`${h.baseUrl}/downloads/..%2Fmaster.toml`)).status).toBe(404);

    const agent = track(connectAgent(h.baseUrl, { registrationToken: registration.token }));
    await waitForConnect(agent);
    const registerAck = await emitAck<AgentAck>(agent, AGENT_EVENTS.REGISTER, REGISTER_PAYLOAD);
    expect(registerAck.ok).toBe(true);
    expect(registerAck.nodeId).toBeTypeOf('string');
    expect(registerAck.secret).toBeTypeOf('string');
    expect(registerAck.node).toMatchObject({ name: 'edge-1', status: 'online', hostname: 'edge-1.internal' });
    const nodeId = registerAck.nodeId!;
    const secret = registerAck.secret!;

    const reused = track(connectAgent(h.baseUrl, { registrationToken: registration.token }));
    const reusedError = await waitForConnectError(reused);
    expect(reusedError.message).toBe('invalid_registration_token');
    expect((await fetch(registration.installScriptUrl)).status).toBe(410);

    const invalidClient = track(connectClient(h.baseUrl, 'not-a-valid-token-value'));
    expect((await waitForConnectError(invalidClient)).message).toBe('unauthorized');

    const client = track(connectClient(h.baseUrl, adminToken));
    const snapshotPromise = waitForEvent<NodeSnapshot>(client, CLIENT_EVENTS.NODES_SNAPSHOT);
    await waitForConnect(client);
    const snapshot = await snapshotPromise;
    expect(snapshot.nodes).toHaveLength(1);
    expect(snapshot.nodes[0]).toMatchObject({
      id: nodeId,
      name: 'edge-1',
      group: 'prod',
      region: '上海',
      tags: ['web', 'api'],
      status: 'online',
      agentVersion: 'test-1.0.0',
    });
    expect(snapshot.nodes[0]?.info?.hostname).toBe('edge-1.internal');

    const secondClient = track(connectClient(h.baseUrl, adminToken));
    const secondSnapshot = waitForEvent<NodeSnapshot>(secondClient, CLIENT_EVENTS.NODES_SNAPSHOT);
    await waitForConnect(secondClient);
    await secondSnapshot;

    h.ctx.telemetryService.ingest(nodeId, sampleMetrics({ cpuPercent: 11 }), Date.now() - 5000);
    const telemetryPromise = waitForEvent<TelemetryUpdate>(
      client,
      CLIENT_EVENTS.TELEMETRY_UPDATE,
      (update) => update.nodeId === nodeId && update.metrics.cpuPercent === 42,
    );
    agent.emit(AGENT_EVENTS.TELEMETRY_PUSH, sampleMetrics({ cpuPercent: 42 }));
    const telemetry = await telemetryPromise;
    expect(telemetry.metrics.memory.usagePercent).toBe(37.5);
    expect((await apiJson(h.baseUrl, `/api/nodes/${nodeId}`, { token: adminToken })).status).toBe(200);

    const history = await apiJson<{ points: unknown[]; range: string }>(
      h.baseUrl,
      `/api/nodes/${nodeId}/telemetry/history?range=15m`,
      { token: adminToken },
    );
    expect(history.status).toBe(200);
    expect(history.body.range).toBe('15m');
    expect(history.body.points.length).toBeGreaterThanOrEqual(1);
    expect((await apiJson(h.baseUrl, `/api/nodes/${nodeId}/telemetry/history?range=1y`, { token: adminToken })).status).toBe(400);

    const heartbeat = await new Promise<{ ok: boolean; ts: number }>((resolve) => {
      agent.emit(AGENT_EVENTS.HEARTBEAT, { ts: Date.now(), agentVersion: 'test-1.1.0' }, resolve);
    });
    expect(heartbeat.ok).toBe(true);
    await waitUntil(() => h.ctx.nodeService.getNode(nodeId).agentVersion === 'test-1.1.0');

    const rpcCalls: Array<{ method: string; params: unknown }> = [];
    agent.on(AGENT_EVENTS.RPC_EXEC, (request: { method: string; params: unknown }, callback: (response: unknown) => void) => {
      rpcCalls.push(request);
      if (request.method === 'system.ports') {
        callback({
          ok: true,
          data: {
            items: [{ protocol: 'tcp', address: '0.0.0.0', port: 8080, state: 'LISTEN', pid: 123, process: 'nginx' }],
            total: 1,
          },
        });
      } else if (request.method === 'system.killProcess') {
        callback({ ok: true, data: { ok: true } });
      } else if (request.method === 'system.processes') {
        callback({ ok: false, error: { code: 'permission_denied', message: '禁止读取' } });
      } else {
        callback({ ok: false, error: { code: 'method_not_found', message: 'unknown' } });
      }
    });

    const ports = await apiJson<PortListResult>(h.baseUrl, `/api/nodes/${nodeId}/ports`, { token: adminToken });
    expect(ports.status).toBe(200);
    expect(ports.body.total).toBe(1);
    expect(ports.body.items[0]).toMatchObject({ port: 8080, process: 'nginx' });

    const kill = await apiJson(h.baseUrl, `/api/nodes/${nodeId}/processes/kill`, {
      method: 'POST',
      token: adminToken,
      body: { pid: 123, signal: 'SIGTERM' },
    });
    expect(kill.status).toBe(200);
    expect(rpcCalls.at(-1)).toEqual({ method: 'system.killProcess', params: { pid: 123, signal: 'SIGTERM' } });

    const deniedProcesses = await apiJson<{ error: { code: string } }>(
      h.baseUrl,
      `/api/nodes/${nodeId}/processes?limit=5`,
      { token: adminToken },
    );
    expect(deniedProcesses.status).toBe(403);
    expect(deniedProcesses.body.error.code).toBe('permission_denied');

    expect(
      (
        await apiJson(h.baseUrl, `/api/nodes/${nodeId}/processes/kill`, {
          method: 'POST',
          token: adminToken,
          body: { pid: 1 },
        })
      ).status,
    ).toBe(400);

    let openCount = 0;
    const ptyInputs: Array<{ sessionId: string; data: string }> = [];
    const ptyResizes: Array<{ sessionId: string; cols: number; rows: number }> = [];
    let ptyCloseCount = 0;
    agent.on(AGENT_EVENTS.STREAM_PTY_OPEN, (payload: { sessionId: string }, ack: (response: unknown) => void) => {
      openCount += 1;
      // Deliberately emit output before the open ack: the master must already route it to the client.
      agent.emit(AGENT_EVENTS.STREAM_PTY_DATA, {
        sessionId: payload.sessionId,
        data: Buffer.from('welcome$ ').toString('base64'),
      });
      ack({ ok: true });
    });
    agent.on(AGENT_EVENTS.STREAM_PTY_INPUT, (payload: { sessionId: string; data: string }) => ptyInputs.push(payload));
    agent.on(AGENT_EVENTS.STREAM_PTY_RESIZE, (payload: { sessionId: string; cols: number; rows: number }) =>
      ptyResizes.push(payload),
    );
    agent.on(AGENT_EVENTS.STREAM_PTY_CLOSE, () => {
      ptyCloseCount += 1;
    });

    const sessionId = 'pty_session_0001';
    const ptyDataPromise = waitForEvent<{ sessionId: string; data: string }>(
      client,
      CLIENT_EVENTS.STREAM_PTY_DATA,
      (message) => message.sessionId === sessionId,
    );
    const openAck = await emitAck<PtyOpenAck>(client, CLIENT_EVENTS.STREAM_PTY_OPEN, {
      sessionId,
      nodeId,
      cols: 100,
      rows: 30,
    });
    expect(openAck).toEqual({ ok: true });
    const firstOutput = await ptyDataPromise;
    expect(Buffer.from(firstOutput.data, 'base64').toString()).toBe('welcome$ ');
    expect(openCount).toBe(1);

    const duplicateAck = await emitAck<PtyOpenAck>(client, CLIENT_EVENTS.STREAM_PTY_OPEN, {
      sessionId,
      nodeId,
      cols: 100,
      rows: 30,
    });
    expect(duplicateAck.ok).toBe(false);
    if (!duplicateAck.ok) expect(duplicateAck.error.code).toBe('session_exists');
    expect(openCount).toBe(1);

    secondClient.emit(CLIENT_EVENTS.STREAM_PTY_INPUT, {
      sessionId,
      data: Buffer.from('hijack\r').toString('base64'),
    });
    await new Promise((resolve) => setTimeout(resolve, 120));
    expect(ptyInputs).toHaveLength(0);

    client.emit(CLIENT_EVENTS.STREAM_PTY_INPUT, {
      sessionId,
      data: Buffer.from('echo ok\r').toString('base64'),
    });
    await waitUntil(() => ptyInputs.length === 1);
    expect(Buffer.from(ptyInputs[0]!.data, 'base64').toString()).toBe('echo ok\r');

    client.emit(CLIENT_EVENTS.STREAM_PTY_RESIZE, { sessionId, cols: 120, rows: 40 });
    await waitUntil(() => ptyResizes.length === 1);
    expect(ptyResizes[0]).toEqual({ sessionId, cols: 120, rows: 40 });

    const exitPromise = waitForEvent<{ sessionId: string; exitCode: number }>(
      client,
      CLIENT_EVENTS.STREAM_PTY_EXIT,
      (message) => message.sessionId === sessionId,
    );
    agent.emit(AGENT_EVENTS.STREAM_PTY_EXIT, { sessionId, exitCode: 0 });
    expect((await exitPromise).exitCode).toBe(0);

    const offlinePromise = waitForEvent<NodeStatusEvent>(
      client,
      CLIENT_EVENTS.NODE_STATUS,
      (event) => event.nodeId === nodeId && event.status === 'offline',
    );
    agent.disconnect();
    await offlinePromise;
    expect(ptyCloseCount).toBe(0);

    const offlinePorts = await apiJson<{ error: { code: string } }>(h.baseUrl, `/api/nodes/${nodeId}/ports`, {
      token: adminToken,
    });
    expect(offlinePorts.status).toBe(503);
    expect(offlinePorts.body.error.code).toBe('node_offline');

    const offlinePty = await emitAck<PtyOpenAck>(client, CLIENT_EVENTS.STREAM_PTY_OPEN, {
      sessionId: 'pty_session_0002',
      nodeId,
      cols: 100,
      rows: 30,
    });
    expect(offlinePty.ok).toBe(false);
    if (!offlinePty.ok) expect(offlinePty.error.code).toBe('node_offline');

    const badSecret = track(connectAgent(h.baseUrl, { nodeId, secret: 'wrong-secret-value' }));
    expect((await waitForConnectError(badSecret)).message).toBe('invalid_node_credentials');

    const onlinePromise = waitForEvent<NodeStatusEvent>(
      client,
      CLIENT_EVENTS.NODE_STATUS,
      (event) => event.nodeId === nodeId && event.status === 'online',
    );
    const agentAgain = track(connectAgent(h.baseUrl, { nodeId, secret }));
    await waitForConnect(agentAgain);
    await onlinePromise;

    const updated = await apiJson<{ node: { name: string; group: string } }>(h.baseUrl, `/api/nodes/${nodeId}`, {
      method: 'PATCH',
      token: adminToken,
      body: { name: 'edge-renamed', group: 'staging' },
    });
    expect(updated.status).toBe(200);
    expect(updated.body.node).toMatchObject({ name: 'edge-renamed', group: 'staging' });

    await waitUntil(() => h.ctx.agentGateway.isOnline(nodeId));

    // A second connection with the same secret supersedes the old socket without flipping the node offline.
    const agentSuperseding = track(connectAgent(h.baseUrl, { nodeId, secret }));
    await waitForConnect(agentSuperseding);
    await waitUntil(() => h.ctx.agentGateway.isOnline(nodeId));
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(h.ctx.nodeService.getNode(nodeId).status).toBe('online');

    const removedPromise = waitForEvent<{ nodeId: string }>(
      client,
      CLIENT_EVENTS.NODE_REMOVED,
      (event) => event.nodeId === nodeId,
    );
    const removed = await apiJson(h.baseUrl, `/api/nodes/${nodeId}`, { method: 'DELETE', token: adminToken });
    expect(removed.status).toBe(200);
    await removedPromise;
    expect((await apiJson(h.baseUrl, '/api/nodes', { token: adminToken })).body).toEqual({ nodes: [] });
    expect(h.ctx.agentGateway.isOnline(nodeId)).toBe(false);
  });
});
