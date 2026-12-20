import { createHash, createHmac } from 'node:crypto';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type IncomingHttpHeaders, type Server } from 'node:http';
import { createServer as createNetServer, type AddressInfo } from 'node:net';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { RegistrationTokenCreated } from '@xekipanel/protocol';
import type { Socket } from 'socket.io-client';
import {
  apiJson,
  connectAgent,
  emitAck,
  loginAsAdmin,
  sampleMetrics,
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
  setRpc: (handler: RpcHandler) => void;
}

function registerPayload(hostname: string, arch = 'amd64') {
  return {
    name: hostname,
    agentVersion: 'test-4.0.0',
    systemInfo: {
      hostname,
      os: 'Debian GNU/Linux 12',
      kernel: '6.8.0-test',
      arch,
      cpuModel: 'Test CPU',
      cpuCores: 4,
      totalMemoryBytes: 8 * 1024 ** 3,
      totalDiskBytes: 100 * 1024 ** 3,
    },
  };
}

async function closeServer(server: Server | null): Promise<void> {
  if (!server) return;
  await new Promise<void>((resolve) => server.close(() => resolve()));
}

describe('Phase 4 master routes', () => {
  let h: TestHarness;
  const servers: Server[] = [];

  beforeEach(async () => {
    h = await startHarness(`
[alerts]
enabled = true
evaluation_interval_seconds = 300
`);
  });

  afterEach(async () => {
    await h.close();
    while (servers.length > 0) await closeServer(servers.pop()!);
  });

  async function registerNode(hostname = 'phase4-node', handler?: RpcHandler, arch = 'amd64'): Promise<RegisteredNode> {
    const adminToken = await loginAsAdmin(h.baseUrl);
    const created = await apiJson<RegistrationTokenCreated>(h.baseUrl, '/api/nodes/registration-tokens', {
      method: 'POST',
      token: adminToken,
      body: { name: hostname, group: 'p4' },
    });
    expect(created.status).toBe(200);
    const agent = connectAgent(h.baseUrl, { registrationToken: created.body.token });
    h.sockets.push(agent);
    await waitForConnect(agent);
    const ack = await emitAck<AgentAck>(agent, 'agent:register', registerPayload(hostname, arch));
    expect(ack.ok).toBe(true);
    let current: RpcHandler =
      handler ??
      (() => ({ ok: false, error: { code: 'method_not_found', message: 'unhandled' } }));
    const calls: RpcCall[] = [];
    agent.on('rpc:exec', (request: { method: string; params: Record<string, unknown> }, callback: (response: unknown) => void) => {
      calls.push({ method: request.method, params: request.params });
      const result = current(request.method, request.params) as { ok?: unknown; error?: unknown } | undefined;
      if (result && result.ok === false && result.error) callback(result);
      else callback({ ok: true, data: result });
    });
    return {
      adminToken,
      nodeId: ack.nodeId!,
      agent,
      calls,
      setRpc(next: RpcHandler) {
        current = next;
      },
    };
  }

  it('manages alert channels, rules, evaluation, silences and notifications', async () => {
    const received: Array<{ path: string; headers: IncomingHttpHeaders; body: string }> = [];
    const hookServer = createServer(async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(Buffer.from(chunk));
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');
      received.push({ path: url.pathname, headers: req.headers, body: Buffer.concat(chunks).toString('utf8') });
      if (url.pathname === '/fail') {
        res.writeHead(500, { 'Content-Type': 'text/plain' });
        res.end('boom');
        return;
      }
      if (url.pathname === '/wecom') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ errcode: 310000, errmsg: 'sign not match' }));
        return;
      }
      if (url.pathname === '/ding') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ errcode: 0, errmsg: 'ok' }));
        return;
      }
      if (url.pathname === '/feishu') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ code: 0, msg: 'success' }));
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end('{}');
    });
    servers.push(hookServer);
    await new Promise<void>((resolve) => hookServer.listen(0, '127.0.0.1', () => resolve()));
    const hookBase = `http://127.0.0.1:${(hookServer.address() as AddressInfo).port}`;

    const smtpMessages: string[] = [];
    const smtpServer = createNetServer((socket) => {
      let buffer = '';
      let inData = false;
      socket.write('220 mock-smtp ESMTP\r\n');
      socket.on('data', (chunk) => {
        buffer += chunk.toString('utf8');
        for (;;) {
          if (inData) {
            const end = buffer.indexOf('\r\n.\r\n');
            if (end < 0) return;
            smtpMessages.push(buffer.slice(0, end));
            buffer = buffer.slice(end + 5);
            inData = false;
            socket.write('250 OK queued\r\n');
            continue;
          }
          const lineEnd = buffer.indexOf('\r\n');
          if (lineEnd < 0) return;
          const line = buffer.slice(0, lineEnd);
          buffer = buffer.slice(lineEnd + 2);
          const verb = line.split(' ')[0]?.toUpperCase();
          if (verb === 'EHLO' || verb === 'HELO') socket.write('250-mock-smtp\r\n250 8BITMIME\r\n');
          else if (verb === 'MAIL' || verb === 'RCPT' || verb === 'RSET' || verb === 'NOOP') socket.write('250 OK\r\n');
          else if (verb === 'DATA') {
            inData = true;
            socket.write('354 End data with <CR><LF>.<CR><LF>\r\n');
          } else if (verb === 'QUIT') {
            socket.write('221 Bye\r\n');
            socket.end();
            return;
          } else {
            socket.write('250 OK\r\n');
          }
        }
      });
    });
    servers.push(smtpServer as unknown as Server);
    await new Promise<void>((resolve) => smtpServer.listen(0, '127.0.0.1', () => resolve()));
    const smtpPort = (smtpServer.address() as AddressInfo).port;

    const { adminToken, nodeId } = await registerNode('alert-node');
    const status = await apiJson<{ enabled: boolean; evaluationIntervalSeconds: number; activeEvents: number }>(
      h.baseUrl,
      '/api/alerts/status',
      { token: adminToken },
    );
    expect(status.status).toBe(200);
    expect(status.body).toEqual({ enabled: true, evaluationIntervalSeconds: 300, activeEvents: 0 });

    // Channel validation.
    const badWebhook = await apiJson(h.baseUrl, '/api/alerts/channels', {
      method: 'POST',
      token: adminToken,
      body: { name: 'bad', type: 'webhook', config: { url: 'ftp://example.com' } },
    });
    expect(badWebhook.status).toBe(400);
    const badEmail = await apiJson(h.baseUrl, '/api/alerts/channels', {
      method: 'POST',
      token: adminToken,
      body: { name: 'bad', type: 'email', config: { host: '127.0.0.1', port: 25, from: 'nope', to: '' } },
    });
    expect(badEmail.status).toBe(400);

    const createChannel = async (body: Record<string, unknown>) => {
      const response = await apiJson<{ channel: { id: string; name: string; type: string; config: Record<string, unknown>; enabled: boolean } }>(
        h.baseUrl,
        '/api/alerts/channels',
        { method: 'POST', token: adminToken, body },
      );
      expect(response.status).toBe(200);
      return response.body.channel;
    };

    const webhook = await createChannel({
      name: 'webhook',
      type: 'webhook',
      config: { url: `${hookBase}/hook`, secret: 's3cret' },
    });
    const failing = await createChannel({ name: 'failing', type: 'webhook', config: { url: `${hookBase}/fail` } });
    const ding = await createChannel({ name: 'ding', type: 'dingtalk', config: { url: `${hookBase}/ding` } });
    const feishu = await createChannel({ name: 'feishu', type: 'feishu', config: { url: `${hookBase}/feishu` } });
    const wecom = await createChannel({ name: 'wecom', type: 'wecom', config: { url: `${hookBase}/wecom` } });
    const email = await createChannel({
      name: 'email',
      type: 'email',
      config: {
        host: '127.0.0.1',
        port: smtpPort,
        secure: false,
        username: '',
        password: 'mail-password',
        from: 'panel@example.com',
        to: 'ops@example.com, admin@example.com',
      },
    });
    expect(email.config.to).toEqual(['ops@example.com', 'admin@example.com']);

    // Channel test endpoints and provider payload formats.
    const webhookTest = await apiJson<{ ok: boolean }>(h.baseUrl, `/api/alerts/channels/${webhook.id}/test`, {
      method: 'POST',
      token: adminToken,
      body: {},
    });
    expect(webhookTest.status).toBe(200);
    expect(webhookTest.body.ok).toBe(true);
    const testDelivery = received.find((item) => item.path === '/hook');
    expect(testDelivery).toBeTruthy();
    expect(JSON.parse(testDelivery!.body).event).toBe('test');
    const expectedSignature = `sha256=${createHmac('sha256', 's3cret').update(testDelivery!.body).digest('hex')}`;
    expect(testDelivery!.headers['x-xekipanel-signature']).toBe(expectedSignature);

    const failTest = await apiJson(h.baseUrl, `/api/alerts/channels/${failing.id}/test`, {
      method: 'POST',
      token: adminToken,
      body: {},
    });
    expect(failTest.status).toBe(422);
    expect(failTest.body).toMatchObject({ error: { code: 'notify_failed' } });

    const dingTest = await apiJson(h.baseUrl, `/api/alerts/channels/${ding.id}/test`, {
      method: 'POST',
      token: adminToken,
      body: {},
    });
    expect(dingTest.status).toBe(200);
    const dingBody = JSON.parse(received.find((item) => item.path === '/ding')!.body) as {
      msgtype: string;
      text: { content: string };
    };
    expect(dingBody.msgtype).toBe('text');
    expect(dingBody.text.content).toContain('XekiPanel');

    const feishuTest = await apiJson(h.baseUrl, `/api/alerts/channels/${feishu.id}/test`, {
      method: 'POST',
      token: adminToken,
      body: {},
    });
    expect(feishuTest.status).toBe(200);
    const feishuBody = JSON.parse(received.find((item) => item.path === '/feishu')!.body) as {
      msg_type: string;
      content: { text: string };
    };
    expect(feishuBody.msg_type).toBe('text');

    const wecomTest = await apiJson(h.baseUrl, `/api/alerts/channels/${wecom.id}/test`, {
      method: 'POST',
      token: adminToken,
      body: {},
    });
    expect(wecomTest.status).toBe(422);
    expect(wecomTest.body).toMatchObject({ error: { code: 'notify_failed' } });

    const emailTest = await apiJson(h.baseUrl, `/api/alerts/channels/${email.id}/test`, {
      method: 'POST',
      token: adminToken,
      body: {},
    });
    expect(emailTest.status).toBe(200);
    expect(smtpMessages.length).toBe(1);
    expect(smtpMessages[0]).toContain('To: ops@example.com, admin@example.com');
    expect(smtpMessages[0]).toContain('XekiPanel');

    // Update preserves the SMTP password when omitted and toggles enabled state.
    const updatedEmail = await apiJson<{ channel: { enabled: boolean; config: Record<string, unknown> } }>(
      h.baseUrl,
      `/api/alerts/channels/${email.id}`,
      {
        method: 'PUT',
        token: adminToken,
        body: {
          name: 'email-updated',
          type: 'email',
          config: {
            host: '127.0.0.1',
            port: smtpPort,
            secure: false,
            username: '',
            from: 'panel@example.com',
            to: 'ops@example.com',
          },
          enabled: false,
        },
      },
    );
    expect(updatedEmail.status).toBe(200);
    expect(updatedEmail.body.channel.enabled).toBe(false);
    expect(updatedEmail.body.channel.config.password).toBe('mail-password');
    const updatedDisabled = await apiJson<{ channel: { enabled: boolean } }>(
      h.baseUrl,
      `/api/alerts/channels/${ding.id}`,
      { method: 'PUT', token: adminToken, body: { name: 'ding', type: 'dingtalk', config: { url: `${hookBase}/ding` }, enabled: false } },
    );
    expect(updatedDisabled.body.channel.enabled).toBe(false);
    const channelsList = await apiJson<{ channels: Array<{ id: string; enabled: boolean }> }>(h.baseUrl, '/api/alerts/channels', {
      token: adminToken,
    });
    expect(channelsList.body.channels.find((item) => item.id === ding.id)?.enabled).toBe(false);

    const invalidRule = await apiJson(h.baseUrl, '/api/alerts/rules', {
      method: 'POST',
      token: adminToken,
      body: { name: 'bad', metric: 'gpu', operator: 'gt', threshold: 1 },
    });
    expect(invalidRule.status).toBe(400);

    const createRule = async (body: Record<string, unknown>) => {
      const response = await apiJson<{ rule: { id: string; [key: string]: unknown } }>(h.baseUrl, '/api/alerts/rules', {
        method: 'POST',
        token: adminToken,
        body,
      });
      expect(response.status).toBe(200);
      return response.body.rule;
    };
    const rule = await createRule({
      name: 'cpu-high',
      metric: 'cpuPercent',
      operator: 'gt',
      threshold: 50,
      forSeconds: 10,
      severity: 'critical',
      nodeIds: [nodeId],
      channelIds: [webhook.id, ding.id, failing.id],
    });
    expect(rule.forSeconds).toBe(10);
    const failRule = await createRule({
      name: 'cpu-fail-channel',
      metric: 'cpuPercent',
      operator: 'gt',
      threshold: 80,
      severity: 'warning',
      nodeIds: [nodeId],
      channelIds: [failing.id],
    });
    expect(failRule.name).toBe('cpu-fail-channel');

    const updatedRuleResponse = await apiJson<{ rule: { name: string; threshold: number; enabled: boolean } }>(
      h.baseUrl,
      `/api/alerts/rules/${failRule.id}`,
      {
        method: 'PUT',
        token: adminToken,
        body: {
          name: 'cpu-fail-channel',
          metric: 'cpuPercent',
          operator: 'gt',
          threshold: 80,
          severity: 'warning',
          nodeIds: [nodeId],
          channelIds: [failing.id],
          enabled: false,
        },
      },
    );
    expect(updatedRuleResponse.status).toBe(200);
    expect(updatedRuleResponse.body.rule.enabled).toBe(false);
    const rulesList = await apiJson<{ rules: Array<{ id: string }> }>(h.baseUrl, '/api/alerts/rules', { token: adminToken });
    expect(rulesList.body.rules.length).toBe(2);

    // Silence suppresses evaluation for its scope.
    const now = Date.now();
    const silence = await apiJson<{ silence: { id: string } }>(h.baseUrl, '/api/alerts/silences', {
      method: 'POST',
      token: adminToken,
      body: { name: 'maintenance', startsAt: now - 60_000, endsAt: now + 600_000, nodeId, metric: 'cpuPercent' },
    });
    expect(silence.status).toBe(200);
    const invalidSilence = await apiJson(h.baseUrl, '/api/alerts/silences', {
      method: 'POST',
      token: adminToken,
      body: { name: 'bad', startsAt: now, endsAt: now },
    });
    expect(invalidSilence.status).toBe(400);

    h.ctx.telemetryService.ingest(nodeId, sampleMetrics({ cpuPercent: 90 }), now);
    await h.ctx.alertService.evaluateOnce(now);
    expect((await apiJson<{ total: number }>(h.baseUrl, '/api/alerts/events', { token: adminToken })).body.total).toBe(0);
    expect(silence.body.silence.id).toBeTruthy();
    expect((await apiJson(h.baseUrl, `/api/alerts/silences/${silence.body.silence.id}`, { method: 'DELETE', token: adminToken })).status).toBe(200);

    // forSeconds delays the firing event.
    await h.ctx.alertService.evaluateOnce(now);
    await h.ctx.alertService.evaluateOnce(now + 5_000);
    expect((await apiJson<{ total: number }>(h.baseUrl, '/api/alerts/events', { token: adminToken })).body.total).toBe(0);
    await h.ctx.alertService.evaluateOnce(now + 11_000);
    const firingList = await apiJson<{
      events: Array<Record<string, unknown>>;
      total: number;
    }>(h.baseUrl, '/api/alerts/events?status=firing', { token: adminToken });
    expect(firingList.body.total).toBe(1);
    const firing = firingList.body.events[0]!;
    expect(firing).toMatchObject({
      ruleId: rule.id,
      ruleName: 'cpu-high',
      nodeId,
      metric: 'cpuPercent',
      threshold: 50,
      value: 90,
      severity: 'critical',
      status: 'firing',
      startedAt: now,
      resolvedAt: null,
    });
    expect(String(firing.message)).toContain('CPU 使用率');
    expect(typeof firing.notifiedAt).toBe('number');
    expect(firing.notifyError).toContain('failing');
    const firingPayloads = received
      .filter((item) => item.path === '/hook')
      .map((item) => JSON.parse(item.body) as Record<string, unknown>)
      .filter((payload) => payload.event === 'firing');
    expect(firingPayloads.length).toBe(1);
    expect(firingPayloads[0]).toMatchObject({ ruleName: 'cpu-high', nodeId, status: 'firing', value: 90 });

    // Active value updates do not duplicate notifications.
    const hookCountBefore = received.length;
    h.ctx.telemetryService.ingest(nodeId, sampleMetrics({ cpuPercent: 95 }), now + 12_000);
    await h.ctx.alertService.evaluateOnce(now + 12_500);
    expect(received.length).toBe(hookCountBefore);
    const statusAfterFire = await apiJson<{ enabled: boolean; activeEvents: number }>(h.baseUrl, '/api/alerts/status', {
      token: adminToken,
    });
    expect(statusAfterFire.body.enabled).toBe(true);
    expect(statusAfterFire.body.activeEvents).toBe(1);
    const updatedFiring = await apiJson<{ events: Array<{ value: number }> }>(h.baseUrl, '/api/alerts/events?status=firing', {
      token: adminToken,
    });
    expect(updatedFiring.body.events[0]?.value).toBe(95);

    // Recovery resolves the event and notifies again.
    h.ctx.telemetryService.ingest(nodeId, sampleMetrics({ cpuPercent: 20 }), now + 15_000);
    await h.ctx.alertService.evaluateOnce(now + 15_000);
    const resolvedList = await apiJson<{ events: Array<Record<string, unknown>>; total: number }>(
      h.baseUrl,
      '/api/alerts/events?status=resolved',
      { token: adminToken },
    );
    expect(resolvedList.body.total).toBe(1);
    expect(resolvedList.body.events[0]).toMatchObject({ status: 'resolved', value: 20, resolvedAt: now + 15_000 });
    const resolvedPayloads = received
      .filter((item) => item.path === '/hook')
      .map((item) => JSON.parse(item.body) as Record<string, unknown>)
      .filter((payload) => payload.event === 'resolved');
    expect(resolvedPayloads.length).toBe(1);
    expect((await apiJson<{ activeEvents: number }>(h.baseUrl, '/api/alerts/status', { token: adminToken })).body.activeEvents).toBe(0);

    // Disabled rules are skipped; enabled rules with failing channels still record events with notifyError.
    await h.ctx.alertService.evaluateOnce(now + 16_000);
    expect((await apiJson<{ total: number }>(h.baseUrl, '/api/alerts/events', { token: adminToken })).body.total).toBe(1);
    await apiJson(h.baseUrl, `/api/alerts/rules/${rule.id}`, {
      method: 'PUT',
      token: adminToken,
      body: { ...rule, enabled: false },
    });
    await apiJson(h.baseUrl, `/api/alerts/rules/${failRule.id}`, {
      method: 'PUT',
      token: adminToken,
      body: { ...failRule, enabled: true, forSeconds: 0 },
    });
    h.ctx.telemetryService.ingest(nodeId, sampleMetrics({ cpuPercent: 85 }), now + 20_000);
    await h.ctx.alertService.evaluateOnce(now + 20_000);
    const failEvents = await apiJson<{ events: Array<{ ruleName: string; notifyError: string; notifiedAt: number }> }>(
      h.baseUrl,
      '/api/alerts/events?status=firing',
      { token: adminToken },
    );
    expect(failEvents.body.events.some((event) => event.ruleName === 'cpu-fail-channel' && event.notifyError.includes('HTTP 500'))).toBe(true);

    // Event, rule, silence and channel deletion.
    const eventId = String(firing.id);
    expect((await apiJson(h.baseUrl, `/api/alerts/events/${eventId}`, { method: 'DELETE', token: adminToken })).status).toBe(200);
    expect((await apiJson(h.baseUrl, `/api/alerts/rules/${rule.id}`, { method: 'DELETE', token: adminToken })).status).toBe(200);
    expect((await apiJson(h.baseUrl, `/api/alerts/rules/${rule.id}`, { method: 'DELETE', token: adminToken })).status).toBe(404);
    expect((await apiJson(h.baseUrl, `/api/alerts/channels/${failing.id}`, { method: 'DELETE', token: adminToken })).status).toBe(200);
    expect((await apiJson(h.baseUrl, `/api/alerts/channels/${wecom.id}`, { method: 'DELETE', token: adminToken })).status).toBe(200);
  });

  it('runs batch shell commands and distributes files across nodes', async () => {
    const uploads = new Map<string, { path: string; overwrite: boolean; chunks: Array<{ offset: number; data: Buffer }> }>();
    const finishedUploads: Array<{ path: string; overwrite: boolean; data: Buffer }> = [];
    let timedOut = false;
    const nodeOne = await registerNode('batch-one', (method, params) => {
      switch (method) {
        case 'tasks.run':
          return { exitCode: 0, timedOut, durationMs: 12, output: 'one-ok', truncated: false };
        case 'files.upload.begin':
          uploads.set(String(params.uploadId), {
            path: String(params.path),
            overwrite: Boolean(params.overwrite),
            chunks: [],
          });
          return { ok: true };
        case 'files.upload.chunk': {
          const entry = uploads.get(String(params.uploadId))!;
          entry.chunks.push({ offset: Number(params.offset), data: Buffer.from(String(params.data), 'base64') });
          return { received: entry.chunks.reduce((sum, chunk) => sum + chunk.data.length, 0) };
        }
        case 'files.upload.finish': {
          const entry = uploads.get(String(params.uploadId));
          if (entry) {
            finishedUploads.push({
              path: entry.path,
              overwrite: entry.overwrite,
              data: Buffer.concat(entry.chunks.map((chunk) => chunk.data)),
            });
          }
          uploads.delete(String(params.uploadId));
          return { entry: { path: entry?.path ?? '' } };
        }
        case 'files.upload.abort':
          uploads.delete(String(params.uploadId));
          return { ok: true };
        default:
          return { ok: false, error: { code: 'method_not_found', message: 'unexpected' } };
      }
    });
    const nodeTwo = await registerNode('batch-two', (method) => {
      switch (method) {
        case 'tasks.run':
          return { exitCode: 2, timedOut: false, durationMs: 8, output: 'two-bad', truncated: false };
        case 'files.upload.begin':
          return { ok: false, error: { code: 'permission_denied', message: '目录不可写' } };
        default:
          return { ok: false, error: { code: 'method_not_found', message: 'unexpected' } };
      }
    });
    const token = nodeOne.adminToken;

    const empty = await apiJson(h.baseUrl, '/api/batch/execute', {
      method: 'POST',
      token,
      body: { nodeIds: [], script: 'echo hi' },
    });
    expect(empty.status).toBe(400);
    const unknown = await apiJson(h.baseUrl, '/api/batch/execute', {
      method: 'POST',
      token,
      body: { nodeIds: ['no-such-node'], script: 'echo hi' },
    });
    expect(unknown.status).toBe(404);

    const executed = await apiJson<{ results: Array<Record<string, unknown>> }>(h.baseUrl, '/api/batch/execute', {
      method: 'POST',
      token,
      body: { nodeIds: [nodeOne.nodeId, nodeTwo.nodeId], script: 'echo hi', timeoutSeconds: 15 },
    });
    expect(executed.status).toBe(200);
    expect(executed.body.results).toHaveLength(2);
    expect(executed.body.results[0]).toMatchObject({
      nodeId: nodeOne.nodeId,
      nodeName: 'batch-one',
      ok: true,
      exitCode: 0,
      output: 'one-ok',
      error: '',
    });
    expect(executed.body.results[1]).toMatchObject({
      nodeId: nodeTwo.nodeId,
      nodeName: 'batch-two',
      ok: false,
      exitCode: 2,
      output: 'two-bad',
      error: '退出码 2',
    });
    const runCall = nodeOne.calls.find((call) => call.method === 'tasks.run');
    expect(runCall?.params).toEqual({ kind: 'shell', script: 'echo hi', url: '', timeoutSeconds: 15 });

    timedOut = true;
    const timeoutResult = await apiJson<{ results: Array<{ ok: boolean; error: string }> }>(h.baseUrl, '/api/batch/execute', {
      method: 'POST',
      token,
      body: { nodeIds: [nodeOne.nodeId, nodeOne.nodeId], script: 'sleep 100' },
    });
    expect(timeoutResult.body.results).toHaveLength(1);
    expect(timeoutResult.body.results[0]).toMatchObject({ ok: false, error: '执行超时' });
    timedOut = false;

    const content = Buffer.alloc(600_000);
    for (let index = 0; index < content.length; index += 1) content[index] = index % 251;
    const distributed = await apiJson<{ results: Array<Record<string, unknown>> }>(h.baseUrl, '/api/batch/distribute', {
      method: 'POST',
      token,
      body: {
        nodeIds: [nodeOne.nodeId, nodeTwo.nodeId],
        targetDir: '/tmp/target/',
        filename: 'blob.bin',
        contentBase64: content.toString('base64'),
        overwrite: true,
      },
    });
    expect(distributed.status).toBe(200);
    expect(distributed.body.results[0]).toMatchObject({ nodeName: 'batch-one', ok: true, error: '' });
    expect(String(distributed.body.results[0]?.output)).toContain('/tmp/target/blob.bin');
    expect(distributed.body.results[1]).toMatchObject({ nodeName: 'batch-two', ok: false, error: '目录不可写' });

    const stored = finishedUploads[0];
    expect(stored).toBeTruthy();
    expect(stored?.path).toBe('/tmp/target/blob.bin');
    expect(stored?.overwrite).toBe(true);
    const chunkCalls = nodeOne.calls.filter((call) => call.method === 'files.upload.chunk');
    expect(chunkCalls.length).toBeGreaterThanOrEqual(3);
    expect(stored?.data.equals(content)).toBe(true);
    expect(uploads.size).toBe(0);
    expect(nodeTwo.calls.some((call) => call.method === 'files.upload.abort')).toBe(true);

    const relative = await apiJson(h.baseUrl, '/api/batch/distribute', {
      method: 'POST',
      token,
      body: { nodeIds: [nodeOne.nodeId], targetDir: 'relative', filename: 'a.txt', contentBase64: Buffer.from('x').toString('base64') },
    });
    expect(relative.status).toBe(400);
    const slashName = await apiJson(h.baseUrl, '/api/batch/distribute', {
      method: 'POST',
      token,
      body: { nodeIds: [nodeOne.nodeId], targetDir: '/tmp', filename: '../a.txt', contentBase64: Buffer.from('x').toString('base64') },
    });
    expect(slashName.status).toBe(400);
    const emptyContent = await apiJson(h.baseUrl, '/api/batch/distribute', {
      method: 'POST',
      token,
      body: { nodeIds: [nodeOne.nodeId], targetDir: '/tmp', filename: 'a.txt', contentBase64: '' },
    });
    expect(emptyContent.status).toBe(400);
    const tooLarge = await apiJson(h.baseUrl, '/api/batch/distribute', {
      method: 'POST',
      token,
      body: {
        nodeIds: [nodeOne.nodeId],
        targetDir: '/tmp',
        filename: 'big.bin',
        contentBase64: Buffer.alloc(5 * 1024 * 1024 + 1).toString('base64'),
      },
    });
    expect(tooLarge.status).toBe(400);
    expect(tooLarge.body).toMatchObject({ error: { message: '分发文件不能超过 5MB' } });
  });

  it('proxies firewall and SSH hardening routes with validation and agent error mapping', async () => {
    const firewallStatus = {
      backend: 'ufw',
      available: true,
      active: true,
      defaultIncoming: 'deny',
      rules: [{ number: 1, action: 'allow', port: '22', protocol: 'tcp', from: 'Anywhere', raw: '[ 1] 22/tcp ALLOW IN Anywhere' }],
      output: 'Status: active',
    };
    const sshSettings = {
      permitRootLogin: 'prohibit-password',
      passwordAuthentication: false,
      pubkeyAuthentication: true,
      permitEmptyPasswords: false,
      maxAuthTries: 4,
      loginGraceTime: 60,
      x11Forwarding: false,
    };
    let failSsh = false;
    const node = await registerNode('security-node', (method, params) => {
      switch (method) {
        case 'security.firewall.status':
          return firewallStatus;
        case 'security.firewall.addRule':
          return firewallStatus;
        case 'security.firewall.deleteRule':
          if (params.number === 99) return { ok: false, error: { code: 'not_found', message: '防火墙规则不存在' } };
          return firewallStatus;
        case 'security.firewall.setEnabled':
          return { ...firewallStatus, active: Boolean(params.enabled) };
        case 'security.firewall.reload':
          return firewallStatus;
        case 'security.ssh.status':
          return { available: true, applied: true, configPath: '/etc/ssh/sshd_config', settings: sshSettings, output: '' };
        case 'security.ssh.apply':
          if (failSsh) return { ok: false, error: { code: 'reload_failed', message: '重载 SSH 服务失败' } };
          return { ok: true, output: 'reloaded', settings: params };
        default:
          return { ok: false, error: { code: 'method_not_found', message: 'unexpected' } };
      }
    });
    const token = node.adminToken;

    const fw = await apiJson<typeof firewallStatus>(h.baseUrl, `/api/nodes/${node.nodeId}/firewall`, { token });
    expect(fw.status).toBe(200);
    expect(fw.body).toEqual(firewallStatus);

    const add = await apiJson(h.baseUrl, `/api/nodes/${node.nodeId}/firewall/rules`, {
      method: 'POST',
      token,
      body: { action: 'allow', port: '8080', protocol: 'tcp', from: '10.0.0.0/8' },
    });
    expect(add.status).toBe(200);
    expect(node.calls.find((call) => call.method === 'security.firewall.addRule')?.params).toEqual({
      action: 'allow',
      port: '8080',
      protocol: 'tcp',
      from: '10.0.0.0/8',
    });
    const badPort = await apiJson(h.baseUrl, `/api/nodes/${node.nodeId}/firewall/rules`, {
      method: 'POST',
      token,
      body: { action: 'allow', port: 'http', protocol: 'tcp' },
    });
    expect(badPort.status).toBe(400);
    const badFrom = await apiJson(h.baseUrl, `/api/nodes/${node.nodeId}/firewall/rules`, {
      method: 'POST',
      token,
      body: { action: 'allow', port: '80', protocol: 'tcp', from: '1.2.3.4;rm -rf /' },
    });
    expect(badFrom.status).toBe(400);

    expect(
      (await apiJson(h.baseUrl, `/api/nodes/${node.nodeId}/firewall/rules/1`, { method: 'DELETE', token })).status,
    ).toBe(200);
    expect(node.calls.find((call) => call.method === 'security.firewall.deleteRule')?.params).toEqual({ number: 1 });
    expect(
      (await apiJson(h.baseUrl, `/api/nodes/${node.nodeId}/firewall/rules/99`, { method: 'DELETE', token })).status,
    ).toBe(404);
    expect(
      (await apiJson(h.baseUrl, `/api/nodes/${node.nodeId}/firewall/rules/abc`, { method: 'DELETE', token })).status,
    ).toBe(400);

    const toggled = await apiJson<{ active: boolean }>(h.baseUrl, `/api/nodes/${node.nodeId}/firewall/toggle`, {
      method: 'POST',
      token,
      body: { enabled: false },
    });
    expect(toggled.status).toBe(200);
    expect(toggled.body.active).toBe(false);
    expect(
      (await apiJson(h.baseUrl, `/api/nodes/${node.nodeId}/firewall/reload`, { method: 'POST', token, body: {} })).status,
    ).toBe(200);
    expect((await apiJson(h.baseUrl, '/api/nodes/missing/firewall', { token })).status).toBe(404);

    const ssh = await apiJson<{ settings: typeof sshSettings }>(h.baseUrl, `/api/nodes/${node.nodeId}/ssh`, { token });
    expect(ssh.status).toBe(200);
    expect(ssh.body.settings.maxAuthTries).toBe(4);

    const apply = await apiJson<{ ok: boolean; settings: typeof sshSettings }>(h.baseUrl, `/api/nodes/${node.nodeId}/ssh`, {
      method: 'POST',
      token,
      body: sshSettings,
    });
    expect(apply.status).toBe(200);
    expect(apply.body.ok).toBe(true);
    expect(node.calls.find((call) => call.method === 'security.ssh.apply')?.params).toEqual(sshSettings);
    const invalidSsh = await apiJson(h.baseUrl, `/api/nodes/${node.nodeId}/ssh`, {
      method: 'POST',
      token,
      body: { ...sshSettings, permitRootLogin: 'maybe' },
    });
    expect(invalidSsh.status).toBe(400);
    failSsh = true;
    const failedSsh = await apiJson(h.baseUrl, `/api/nodes/${node.nodeId}/ssh`, {
      method: 'POST',
      token,
      body: sshSettings,
    });
    expect(failedSsh.status).toBe(422);
    expect(failedSsh.body).toMatchObject({ error: { code: 'reload_failed' } });
  });

  it('streams node path archives to an S3-compatible repository and downloads/deletes them', async () => {
    const objects = new Map<string, Buffer>();
    let failHead = false;
    let failPut = false;
    const s3 = createServer(async (req, res) => {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');
      const key = decodeURIComponent(url.pathname.replace(/^\/+/, ''));
      if (req.method === 'HEAD') {
        res.writeHead(failHead ? 403 : 200);
        res.end();
        return;
      }
      if (req.method === 'PUT') {
        const chunks: Buffer[] = [];
        for await (const chunk of req) chunks.push(Buffer.from(chunk));
        if (failPut) {
          res.writeHead(403, { 'Content-Type': 'application/xml' });
          res.end('<Error><Code>AccessDenied</Code></Error>');
          return;
        }
        objects.set(key, Buffer.concat(chunks));
        res.writeHead(200, { ETag: '"mock-etag"' });
        res.end();
        return;
      }
      if (req.method === 'GET') {
        const object = objects.get(key);
        if (!object) {
          res.writeHead(404, { 'Content-Type': 'application/xml' });
          res.end('<Error><Code>NoSuchKey</Code></Error>');
          return;
        }
        res.writeHead(200, { 'Content-Type': 'application/gzip', 'Content-Length': String(object.length) });
        res.end(object);
        return;
      }
      if (req.method === 'DELETE') {
        objects.delete(key);
        res.writeHead(204);
        res.end();
        return;
      }
      res.writeHead(400);
      res.end();
    });
    servers.push(s3);
    await new Promise<void>((resolve) => s3.listen(0, '127.0.0.1', () => resolve()));
    const s3Base = `http://127.0.0.1:${(s3.address() as AddressInfo).port}`;

    const archiveBytes = Buffer.alloc(600_000);
    for (let index = 0; index < archiveBytes.length; index += 1) archiveBytes[index] = (index * 7) % 256;
    const archives = new Map<string, { name: string; bytes: Buffer }>();
    let archiveSeq = 0;
    let createFailure: unknown = null;
    let createRequests = 0;
    const node = await registerNode('backup-node', (method, params) => {
      switch (method) {
        case 'files.backup.create': {
          createRequests += 1;
          if (createFailure) return createFailure;
          archiveSeq += 1;
          const id = archiveSeq.toString(16).padStart(32, '0');
          const name = String(params.name || 'archive') + (String(params.name || '').endsWith('.tar.gz') ? '' : '.tar.gz');
          archives.set(id, { name, bytes: archiveBytes });
          return { id, name, size: archiveBytes.length };
        }
        case 'files.backup.chunk': {
          const archive = archives.get(String(params.id));
          if (!archive) return { ok: false, error: { code: 'not_found', message: '备份归档不存在或已过期' } };
          const offset = Number(params.offset);
          const length = Math.min(Number(params.length), 512 * 1024);
          const slice = archive.bytes.subarray(offset, Math.min(archive.bytes.length, offset + length));
          return {
            data: slice.toString('base64'),
            eof: offset + slice.length >= archive.bytes.length,
            size: archive.bytes.length,
          };
        }
        case 'files.backup.delete':
          archives.delete(String(params.id));
          return { ok: true };
        default:
          return { ok: false, error: { code: 'method_not_found', message: 'unexpected' } };
      }
    });
    const token = node.adminToken;

    const badInput = await apiJson(h.baseUrl, '/api/backup-repositories', {
      method: 'POST',
      token,
      body: { name: 'bad', endpoint: s3Base, region: 'us-east-1', bucket: 'backups', accessKeyId: 'key' },
    });
    expect(badInput.status).toBe(400);
    expect(badInput.body).toMatchObject({ error: { message: '请填写 Secret Access Key' } });
    const badPrefix = await apiJson(h.baseUrl, '/api/backup-repositories', {
      method: 'POST',
      token,
      body: {
        name: 'bad',
        endpoint: s3Base,
        region: 'us-east-1',
        bucket: 'backups',
        prefix: '../escape',
        accessKeyId: 'key',
        secretKey: 'SuperSecretValue123',
      },
    });
    expect(badPrefix.status).toBe(400);

    const createdRepo = await apiJson<{ repository: Record<string, unknown> & { id: string } }>(
      h.baseUrl,
      '/api/backup-repositories',
      {
        method: 'POST',
        token,
        body: {
          name: 'local-s3',
          endpoint: `${s3Base}/`,
          region: 'us-east-1',
          bucket: 'backups',
          prefix: '/daily/',
          accessKeyId: 'key',
          secretKey: 'SuperSecretValue123',
        },
      },
    );
    expect(createdRepo.status).toBe(200);
    expect(createdRepo.body.repository).toMatchObject({
      endpoint: s3Base,
      prefix: 'daily',
      forcePathStyle: true,
      hasSecretKey: true,
    });
    expect(JSON.stringify(createdRepo.body)).not.toContain('SuperSecretValue123');
    const repoId = createdRepo.body.repository.id;

    const repos = await apiJson<{ repositories: Array<{ id: string }> }>(h.baseUrl, '/api/backup-repositories', { token });
    expect(repos.body.repositories.map((item) => item.id)).toContain(repoId);

    const tested = await apiJson<{ ok: boolean; output: string }>(h.baseUrl, `/api/backup-repositories/${repoId}/test`, {
      method: 'POST',
      token,
      body: {},
    });
    expect(tested.status).toBe(200);
    expect(tested.body.ok).toBe(true);
    failHead = true;
    const failedTest = await apiJson(h.baseUrl, `/api/backup-repositories/${repoId}/test`, {
      method: 'POST',
      token,
      body: {},
    });
    expect(failedTest.status).toBe(422);
    expect(failedTest.body).toMatchObject({ error: { code: 's3_error' } });
    failHead = false;

    // Updating without secretKey keeps the stored key; the next backup proves credentials still work.
    const updated = await apiJson<{ repository: { hasSecretKey: boolean; prefix: string; name: string } }>(
      h.baseUrl,
      `/api/backup-repositories/${repoId}`,
      {
        method: 'PUT',
        token,
        body: {
          name: 'local-s3-renamed',
          endpoint: s3Base,
          region: 'us-east-1',
          bucket: 'backups',
          prefix: 'daily',
          accessKeyId: 'key',
        },
      },
    );
    expect(updated.status).toBe(200);
    expect(updated.body.repository.hasSecretKey).toBe(true);
    expect(updated.body.repository.name).toBe('local-s3-renamed');

    const backupCreated = await apiJson<{ record: Record<string, unknown> & { id: string; objectKey: string } }>(
      h.baseUrl,
      '/api/backups',
      { method: 'POST', token, body: { repositoryId: repoId, nodeId: node.nodeId, path: '/var/log', name: 'logs' } },
    );
    expect(backupCreated.status).toBe(200);
    const record = backupCreated.body.record;
    expect(record).toMatchObject({
      repositoryId: repoId,
      name: 'logs.tar.gz',
      nodeId: node.nodeId,
      nodeName: 'backup-node',
      sourcePath: '/var/log',
      size: archiveBytes.length,
    });
    expect(record.objectKey.startsWith(`daily/${node.nodeId}/`)).toBe(true);
    expect(record.objectKey.endsWith('-logs.tar.gz')).toBe(true);
    expect(archives.size).toBe(0);
    expect(createRequests).toBe(1);
    const storedObject = objects.get(`backups/${record.objectKey}`);
    expect(storedObject?.equals(archiveBytes)).toBe(true);

    const listed = await apiJson<{ records: Array<{ id: string }> }>(h.baseUrl, `/api/backup-repositories/${repoId}/records`, {
      token,
    });
    expect(listed.body.records).toHaveLength(1);

    const download = await fetch(`${h.baseUrl}/api/backups/${record.id}/download`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(download.status).toBe(200);
    expect(download.headers.get('content-type')).toBe('application/gzip');
    expect(download.headers.get('content-disposition')).toContain('backup.tar.gz');
    expect(download.headers.get('content-disposition')).toContain('logs.tar.gz');
    const downloaded = Buffer.from(await download.arrayBuffer());
    expect(downloaded.equals(archiveBytes)).toBe(true);
    expect((await fetch(`${h.baseUrl}/api/backups/${record.id}/download`)).status).toBe(401);

    // Upload failure reports backup_failed and still cleans up the agent archive.
    failPut = true;
    const failedBackup = await apiJson(h.baseUrl, '/api/backups', {
      method: 'POST',
      token,
      body: { repositoryId: repoId, nodeId: node.nodeId, path: '/var/log', name: 'fail' },
    });
    expect(failedBackup.status).toBe(422);
    expect(failedBackup.body).toMatchObject({ error: { code: 'backup_failed' } });
    expect(archives.size).toBe(0);
    failPut = false;

    createFailure = { ok: false, error: { code: 'backup_failed', message: '归档失败' } };
    const failedArchive = await apiJson(h.baseUrl, '/api/backups', {
      method: 'POST',
      token,
      body: { repositoryId: repoId, nodeId: node.nodeId, path: '/missing' },
    });
    expect(failedArchive.status).toBe(422);
    expect(failedArchive.body).toMatchObject({ error: { code: 'backup_failed' } });
    createFailure = null;

    const deleted = await apiJson(h.baseUrl, `/api/backups/${record.id}`, { method: 'DELETE', token });
    expect(deleted.status).toBe(200);
    expect(objects.size).toBe(0);
    expect((await apiJson(h.baseUrl, '/api/backup-repositories/no-such-repo/records', { token })).status).toBe(404);
    expect((await apiJson(h.baseUrl, '/api/backups/no-such-backup', { method: 'DELETE', token })).status).toBe(404);

    // Deleting a repository cascades to its backup records.
    const second = await apiJson<{ record: { id: string } }>(h.baseUrl, '/api/backups', {
      method: 'POST',
      token,
      body: { repositoryId: repoId, nodeId: node.nodeId, path: '/etc', name: 'etc' },
    });
    expect(second.status).toBe(200);
    expect((await apiJson(h.baseUrl, `/api/backup-repositories/${repoId}`, { method: 'DELETE', token })).status).toBe(200);
    const remaining = h.ctx.db.get<{ count: number }>('SELECT COUNT(*) AS count FROM backup_records');
    expect(remaining?.count).toBe(0);
    expect((await apiJson(h.baseUrl, `/api/backup-repositories/${repoId}/test`, { method: 'POST', token, body: {} })).status).toBe(404);
  });

  it('forwards batch compress requests to the agent', async () => {
    const node = await registerNode('compress-node', (method, params) => {
      if (method === 'files.archive.compressMany') {
        return { path: String(params.destination), size: 1234 };
      }
      return { ok: false, error: { code: 'method_not_found', message: 'unexpected' } };
    });
    const token = node.adminToken;
    const paths = ['/srv/a.txt', '/srv/docs'];
    const response = await apiJson<{ path: string; size: number }>(
      h.baseUrl,
      `/api/nodes/${node.nodeId}/files/compress-batch`,
      {
        method: 'POST',
        token,
        body: { paths, format: 'tar.gz', destination: '/srv/archive.tar.gz' },
      },
    );
    expect(response.status).toBe(200);
    expect(response.body).toEqual({ path: '/srv/archive.tar.gz', size: 1234 });
    expect(node.calls.find((call) => call.method === 'files.archive.compressMany')?.params).toEqual({
      paths,
      format: 'tar.gz',
      destination: '/srv/archive.tar.gz',
    });
    const empty = await apiJson(h.baseUrl, `/api/nodes/${node.nodeId}/files/compress-batch`, {
      method: 'POST',
      token,
      body: { paths: [], format: 'zip', destination: '/srv/x.zip' },
    });
    expect(empty.status).toBe(400);
    const badFormat = await apiJson(h.baseUrl, `/api/nodes/${node.nodeId}/files/compress-batch`, {
      method: 'POST',
      token,
      body: { paths, format: 'rar', destination: '/srv/x.rar' },
    });
    expect(badFormat.status).toBe(400);
    const tooMany = await apiJson(h.baseUrl, `/api/nodes/${node.nodeId}/files/compress-batch`, {
      method: 'POST',
      token,
      body: {
        paths: Array.from({ length: 201 }, (_, index) => `/srv/f${index}`),
        format: 'tar.gz',
        destination: '/srv/x.tar.gz',
      },
    });
    expect(tooMany.status).toBe(400);
  });

  it('triggers remote agent update using the master download URL and checksum', async () => {
    const node = await registerNode('update-node', (method, params) => {
      if (method === 'agent.update') {
        return { ok: true, previousVersion: '0.0.9', version: params.version };
      }
      return { ok: false, error: { code: 'method_not_found', message: 'unexpected' } };
    });
    const token = node.adminToken;
    const binaryDir = path.join(h.dir, 'no-bin');
    mkdirSync(binaryDir, { recursive: true });
    const binaryName = 'xekipanel-agent-linux-amd64';
    const binaryBytes = Buffer.from('fake-agent-binary-contents');
    writeFileSync(path.join(binaryDir, binaryName), binaryBytes);
    const checksum = createHash('sha256').update(binaryBytes).digest('hex');
    writeFileSync(path.join(binaryDir, `${binaryName}.sha256`), `${checksum}  ${binaryName}\n`);

    const updated = await apiJson<{ ok: boolean; previousVersion: string; version: string }>(
      h.baseUrl,
      `/api/nodes/${node.nodeId}/update`,
      { method: 'POST', token, body: {} },
    );
    expect(updated.status).toBe(200);
    expect(updated.body).toMatchObject({ ok: true, previousVersion: '0.0.9', version: '0.1.0' });
    const call = node.calls.find((item) => item.method === 'agent.update');
    expect(call?.params).toEqual({
      url: `${h.baseUrl}/downloads/${binaryName}`,
      sha256: checksum,
      version: '0.1.0',
    });
    // The binary itself is publicly downloadable with a valid checksum.
    const download = await fetch(`${h.baseUrl}/downloads/${binaryName}`);
    expect(download.status).toBe(200);
    expect(Buffer.from(await download.arrayBuffer()).equals(binaryBytes)).toBe(true);

    // Unsupported architecture.
    const armNode = await registerNode('arm-node', () => ({ ok: false, error: { code: 'method_not_found', message: 'unexpected' } }), 'mips64');
    const badArch = await apiJson(h.baseUrl, `/api/nodes/${armNode.nodeId}/update`, {
      method: 'POST',
      token,
      body: {},
    });
    expect(badArch.status).toBe(400);
    expect(badArch.body).toMatchObject({ error: { code: 'unsupported_arch' } });

    // Missing checksum file.
    rmSync(path.join(binaryDir, `${binaryName}.sha256`));
    const other = await registerNode('no-binary-node');
    const missing = await apiJson(h.baseUrl, `/api/nodes/${other.nodeId}/update`, {
      method: 'POST',
      token,
      body: {},
    });
    expect(missing.status).toBe(404);
    expect(missing.body).toMatchObject({ error: { code: 'agent_binary_missing' } });
    expect((await apiJson(h.baseUrl, '/api/nodes/nope/update', { method: 'POST', token, body: {} })).status).toBe(404);
  });
});
