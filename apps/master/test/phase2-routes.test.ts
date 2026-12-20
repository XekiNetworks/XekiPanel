import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  AGENT_EVENTS,
  type DockerContainerListResult,
  type FileDownloadTicket,
  type RegistrationTokenCreated,
  type TaskExecution,
} from '@xekipanel/protocol';
import type { Socket } from 'socket.io-client';
import {
  apiJson,
  connectAgent,
  connectClient,
  emitAck,
  loginAsAdmin,
  startHarness,
  waitForConnect,
  waitForConnectError,
  type AgentAck,
  type TestHarness,
} from './helpers.js';

const REGISTER_PAYLOAD = {
  agentVersion: 'test-2.0.0',
  systemInfo: {
    hostname: 'phase2.internal',
    os: 'Debian GNU/Linux 12',
    kernel: '6.8.0-test',
    arch: 'amd64',
    cpuModel: 'Test CPU',
    cpuCores: 4,
    totalMemoryBytes: 8 * 1024 ** 3,
    totalDiskBytes: 100 * 1024 ** 3,
  },
};

type RpcHandler = (method: string, params: Record<string, unknown>) => unknown;

interface RegisteredNode {
  adminToken: string;
  nodeId: string;
  agent: Socket;
  setRpc: (handler: RpcHandler) => void;
}

const fileEntry = (path: string, size: number) => ({
  name: path.split('/').pop(),
  path,
  type: 'file',
  size,
  mode: '0644',
  owner: 'root',
  group: 'root',
  uid: 0,
  gid: 0,
  modifiedAt: Date.now(),
  target: null,
});

describe('Phase 2 master routes', () => {
  let h: TestHarness;

  beforeEach(async () => {
    h = await startHarness();
  });

  afterEach(async () => {
    await h.close();
  });

  async function registerNode(): Promise<RegisteredNode> {
    const adminToken = await loginAsAdmin(h.baseUrl);
    const created = await apiJson<RegistrationTokenCreated>(h.baseUrl, '/api/nodes/registration-tokens', {
      method: 'POST',
      token: adminToken,
      body: { name: 'phase2-node', group: 'p2' },
    });
    const agent = connectAgent(h.baseUrl, { registrationToken: created.body.token });
    h.sockets.push(agent);
    await waitForConnect(agent);
    const ack = await emitAck<AgentAck>(agent, AGENT_EVENTS.REGISTER, REGISTER_PAYLOAD);
    expect(ack.ok).toBe(true);
    let current: RpcHandler = () => ({ ok: false, error: { code: 'method_not_found', message: 'unhandled' } });
    agent.on(
      AGENT_EVENTS.RPC_EXEC,
      (request: { method: string; params: Record<string, unknown> }, callback: (response: unknown) => void) => {
        callback(current(request.method, request.params));
      },
    );
    return {
      adminToken,
      nodeId: ack.nodeId!,
      agent,
      setRpc(handler: RpcHandler) {
        current = handler;
      },
    };
  }

  it('streams chunked uploads and ticketed downloads through the agent', async () => {
    const { adminToken, nodeId, setRpc } = await registerNode();
    const uploadData = Buffer.alloc(700 * 1024);
    for (let index = 0; index < uploadData.length; index += 1) uploadData[index] = index % 251;
    const downloadData = Buffer.alloc(600_000);
    for (let index = 0; index < downloadData.length; index += 1) downloadData[index] = (index * 7) % 256;

    const uploadChunks: Buffer[] = [];
    const uploadOffsets: number[] = [];
    const uploadCalls: string[] = [];
    const uploadOverwrites: unknown[] = [];
    let aborted = 0;
    let failChunk = false;
    const downloadOffsets: number[] = [];

    setRpc((method, params) => {
      switch (method) {
        case 'files.upload.begin':
          uploadCalls.push('begin');
          uploadOverwrites.push(params.overwrite);
          return { ok: true, data: { uploadId: params.uploadId } };
        case 'files.upload.chunk': {
          uploadCalls.push('chunk');
          if (failChunk) return { ok: false, error: { code: 'no_space', message: '磁盘空间不足' } };
          const piece = Buffer.from(String(params.data), 'base64');
          uploadChunks.push(piece);
          uploadOffsets.push(Number(params.offset));
          return { ok: true, data: { received: Number(params.offset) + piece.length } };
        }
        case 'files.upload.finish':
          uploadCalls.push('finish');
          return { ok: true, data: fileEntry('/srv/uploaded.bin', Buffer.concat(uploadChunks).length) };
        case 'files.upload.abort':
          aborted += 1;
          return { ok: true, data: { ok: true } };
        case 'files.download.info':
          return { ok: true, data: { name: 'demo.bin', size: downloadData.length } };
        case 'files.download.chunk': {
          const offset = Number(params.offset);
          const length = Number(params.length);
          downloadOffsets.push(offset);
          const slice = downloadData.subarray(offset, Math.min(downloadData.length, offset + length));
          return { ok: true, data: { data: slice.toString('base64'), eof: offset + slice.length >= downloadData.length } };
        }
        default:
          return { ok: false, error: { code: 'method_not_found', message: 'unexpected' } };
      }
    });

    const upload = await fetch(
      `${h.baseUrl}/api/nodes/${nodeId}/files/upload?path=${encodeURIComponent('/srv/uploaded.bin')}&overwrite=false`,
      {
        method: 'POST',
        headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/octet-stream' },
        body: uploadData,
      },
    );
    expect(upload.status).toBe(200);
    const uploadBody = (await upload.json()) as { entry: { size: number; name: string } };
    expect(uploadBody.entry).toMatchObject({ name: 'uploaded.bin', size: uploadData.length });
    expect(uploadCalls).toEqual(['begin', 'chunk', 'chunk', 'chunk', 'finish']);
    expect(uploadOverwrites).toEqual([false]);
    expect(uploadOffsets).toEqual([0, 256 * 1024, 512 * 1024]);
    expect(Buffer.concat(uploadChunks).equals(uploadData)).toBe(true);

    // A mid-upload RPC failure must abort the agent-side temp file and surface the remote error.
    failChunk = true;
    uploadCalls.length = 0;
    const failedUpload = await fetch(
      `${h.baseUrl}/api/nodes/${nodeId}/files/upload?path=${encodeURIComponent('/srv/uploaded.bin')}&overwrite=true`,
      {
        method: 'POST',
        headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/octet-stream' },
        body: uploadData,
      },
    );
    expect(failedUpload.status).toBe(422);
    expect(((await failedUpload.json()) as { error: { code: string } }).error.code).toBe('no_space');
    expect(aborted).toBe(1);
    expect(uploadOverwrites).toEqual([false, true]);
    failChunk = false;
    await new Promise((resolve) => setTimeout(resolve, 150));

    const ticketResponse = await apiJson<FileDownloadTicket>(
      h.baseUrl,
      `/api/nodes/${nodeId}/files/download-ticket`,
      { method: 'POST', token: adminToken, body: { path: '/srv/demo.bin' } },
    );
    expect(ticketResponse.status).toBe(200);
    expect(ticketResponse.body.url).toBe(`/api/files/download?ticket=${encodeURIComponent(ticketResponse.body.ticket)}`);

    const download = await fetch(`${h.baseUrl}${ticketResponse.body.url}`);
    expect(download.status).toBe(200);
    expect(download.headers.get('content-length')).toBe(String(downloadData.length));
    expect(download.headers.get('content-disposition')).toContain("filename*=UTF-8''demo.bin");
    const downloaded = Buffer.from(await download.arrayBuffer());
    expect(downloaded.equals(downloadData)).toBe(true);
    expect(downloadOffsets).toEqual([0, 256 * 1024, 512 * 1024]);

    // Download tickets are scoped: they cannot be used as API bearer tokens or Socket.IO credentials.
    const asBearer = await fetch(`${h.baseUrl}/api/nodes`, {
      headers: { Authorization: `Bearer ${ticketResponse.body.ticket}` },
    });
    expect(asBearer.status).toBe(401);
    const ticketSocket = connectClient(h.baseUrl, ticketResponse.body.ticket);
    h.sockets.push(ticketSocket);
    expect((await waitForConnectError(ticketSocket)).message).toBe('unauthorized');

    expect((await fetch(`${h.baseUrl}/api/files/download?ticket=not-a-valid-ticket`)).status).toBe(401);
  });

  it('exposes Docker RPC wrappers and scheduled-task APIs', async () => {
    const { adminToken, nodeId, setRpc } = await registerNode();
    const calls: Array<{ method: string; params: Record<string, unknown> }> = [];
    let composeFail = false;

    setRpc((method, params) => {
      calls.push({ method, params });
      switch (method) {
        case 'docker.containers.list': {
          const result: DockerContainerListResult = {
            items: [
              {
                id: 'a'.repeat(64),
                name: 'web',
                image: 'nginx:alpine',
                imageId: 'sha256:abc',
                command: 'nginx',
                state: 'running',
                status: 'Up 2 minutes',
                created: 1_700_000_000_000,
                ports: [{ privatePort: 80, publicPort: 8080, type: 'tcp', ip: '0.0.0.0' }],
                labels: {},
                stats: null,
              },
            ],
            total: 1,
          };
          return { ok: true, data: result };
        }
        case 'docker.containers.create':
          return { ok: true, data: { id: 'created-container-id' } };
        case 'docker.containers.start':
          return { ok: true, data: { ok: true } };
        case 'docker.containers.recreate':
          return { ok: true, data: { id: 'recreated-container-id' } };
        case 'docker.images.pull':
          return { ok: true, data: { ok: true } };
        case 'docker.volumes.list':
          return { ok: false, error: { code: 'docker_unavailable', message: 'Docker 服务不可用' } };
        case 'docker.compose.deploy':
          if (composeFail) return { ok: false, error: { code: 'compose_failed', message: 'Compose 执行失败: yaml invalid' } };
          return { ok: true, data: { ok: true, output: 'deployed' } };
        case 'docker.compose.up':
          return { ok: true, data: { ok: true, output: 'started' } };
        case 'tasks.run':
          return { ok: true, data: { exitCode: 0, timedOut: false, durationMs: 7, output: 'task-ok\n', truncated: false } };
        default:
          return { ok: false, error: { code: 'method_not_found', message: 'unexpected' } };
      }
    });

    const list = await apiJson<DockerContainerListResult>(
      h.baseUrl,
      `/api/nodes/${nodeId}/docker/containers`,
      { token: adminToken },
    );
    expect(list.status).toBe(200);
    expect(list.body.items[0]).toMatchObject({ name: 'web', state: 'running' });

    const created = await apiJson<{ id: string }>(h.baseUrl, `/api/nodes/${nodeId}/docker/containers`, {
      method: 'POST',
      token: adminToken,
      body: { image: 'nginx:alpine', ports: ['8080:80'] },
    });
    expect(created.status).toBe(200);
    expect(created.body.id).toBe('created-container-id');
    expect(calls.at(-1)?.method).toBe('docker.containers.create');
    expect(calls.at(-1)?.params).toMatchObject({
      image: 'nginx:alpine',
      name: '',
      command: '',
      env: [],
      ports: ['8080:80'],
      binds: [],
      restartPolicy: 'unless-stopped',
      network: '',
      labels: {},
    });

    const started = await apiJson(h.baseUrl, `/api/nodes/${nodeId}/docker/containers/action`, {
      method: 'POST',
      token: adminToken,
      body: { id: 'created-container-id', action: 'start' },
    });
    expect(started.status).toBe(200);
    expect(calls.at(-1)?.method).toBe('docker.containers.start');

    const recreated = await apiJson<{ id: string }>(h.baseUrl, `/api/nodes/${nodeId}/docker/containers/action`, {
      method: 'POST',
      token: adminToken,
      body: { id: 'created-container-id', action: 'recreate' },
    });
    expect(recreated.body.id).toBe('recreated-container-id');

    const pull = await apiJson(h.baseUrl, `/api/nodes/${nodeId}/docker/images/pull`, {
      method: 'POST',
      token: adminToken,
      body: { ref: 'nginx:alpine' },
    });
    expect(pull.status).toBe(200);
    expect(calls.at(-1)?.method).toBe('docker.images.pull');

    const unavailable = await apiJson<{ error: { code: string } }>(h.baseUrl, `/api/nodes/${nodeId}/docker/volumes`, {
      token: adminToken,
    });
    expect(unavailable.status).toBe(422);
    expect(unavailable.body.error.code).toBe('docker_unavailable');

    const deploy = await apiJson<{ ok: boolean; output: string }>(
      h.baseUrl,
      `/api/nodes/${nodeId}/docker/compose/deploy`,
      { method: 'POST', token: adminToken, body: { name: 'demo', content: 'services: {}' } },
    );
    expect(deploy.status).toBe(200);
    expect(deploy.body).toEqual({ ok: true, output: 'deployed' });

    composeFail = true;
    const failedDeploy = await apiJson<{ error: { code: string; message: string } }>(
      h.baseUrl,
      `/api/nodes/${nodeId}/docker/compose/deploy`,
      { method: 'POST', token: adminToken, body: { name: 'demo', content: 'services: {}' } },
    );
    expect(failedDeploy.status).toBe(422);
    expect(failedDeploy.body.error).toMatchObject({ code: 'compose_failed' });
    composeFail = false;

    expect(
      (
        await apiJson(h.baseUrl, `/api/nodes/${nodeId}/docker/compose/deploy`, {
          method: 'POST',
          token: adminToken,
          body: { name: 'Invalid Name', content: 'services: {}' },
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await apiJson(h.baseUrl, `/api/nodes/${nodeId}/docker/containers`, {
          method: 'POST',
          token: adminToken,
          body: { image: '' },
        })
      ).status,
    ).toBe(400);

    const taskCreated = await apiJson<{ task: { id: string; nextRunAt: number | null; enabled: boolean } }>(
      h.baseUrl,
      `/api/nodes/${nodeId}/tasks`,
      {
        method: 'POST',
        token: adminToken,
        body: { name: 'task', kind: 'shell', cronExpr: '* * * * *', script: 'echo task-ok', timeoutSeconds: 20 },
      },
    );
    expect(taskCreated.status).toBe(200);
    expect(taskCreated.body.task.enabled).toBe(true);
    expect(taskCreated.body.task.nextRunAt).toBeTypeOf('number');
    const taskId = taskCreated.body.task.id;

    expect(
      (
        await apiJson(h.baseUrl, `/api/nodes/${nodeId}/tasks`, {
          method: 'POST',
          token: adminToken,
          body: { name: 'bad', kind: 'shell', cronExpr: '99 * * * *', script: 'echo x' },
        })
      ).status,
    ).toBe(400);

    const run = await apiJson<{ execution: TaskExecution }>(h.baseUrl, `/api/tasks/${taskId}/run`, {
      method: 'POST',
      token: adminToken,
    });
    expect(run.status).toBe(200);
    expect(run.body.execution).toMatchObject({ status: 'success', exitCode: 0, output: 'task-ok\n', trigger: 'manual' });
    const runCall = calls.find((call) => call.method === 'tasks.run');
    expect(runCall?.params).toEqual({ kind: 'shell', script: 'echo task-ok', url: '', timeoutSeconds: 20 });

    const history = await apiJson<{ executions: TaskExecution[] }>(
      h.baseUrl,
      `/api/tasks/${taskId}/executions?limit=5`,
      { token: adminToken },
    );
    expect(history.body.executions).toHaveLength(1);
    expect(history.body.executions[0]?.id).toBe(run.body.execution.id);

    const patched = await apiJson<{ task: { enabled: boolean; nextRunAt: number | null } }>(
      h.baseUrl,
      `/api/tasks/${taskId}`,
      { method: 'PATCH', token: adminToken, body: { enabled: false } },
    );
    expect(patched.body.task).toMatchObject({ enabled: false, nextRunAt: null });

    expect((await apiJson(h.baseUrl, `/api/tasks/${taskId}`, { method: 'DELETE', token: adminToken })).status).toBe(200);
    expect((await apiJson(h.baseUrl, `/api/tasks/${taskId}/executions`, { token: adminToken })).status).toBe(404);
  });
});
