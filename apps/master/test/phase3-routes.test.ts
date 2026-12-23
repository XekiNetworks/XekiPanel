import { fileURLToPath } from 'node:url';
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

const CATALOG_PATH = fileURLToPath(new URL('../../../catalog/apps.json', import.meta.url));

const TEST_CERT = `-----BEGIN CERTIFICATE-----
MIIBhzCCAS2gAwIBAgIULYlFvEI3kDIKwEvcIfALR55NprEwCgYIKoZIzj0EAwIw
FjEUMBIGA1UEAwwLZXhhbXBsZS5jb20wHhcNMjYxMjE5MDMyNDQ4WhcNMzYxMjE2
MDMyNDQ4WjAWMRQwEgYDVQQDDAtleGFtcGxlLmNvbTBZMBMGByqGSM49AgEGCCqG
SM49AwEHA0IABCuBGO30u4RtGmYLqZHUJ9+XV8N1OYr53+f+O6nYMBp3g/AO7wNb
6qodFA2js9ddzOSDVsGErem2md16SdUB0UKjWTBXMB0GA1UdDgQWBBSNFY1r89lC
30jtBc2KDotSK+D03zAPBgNVHRMBAf8EBTADAQH/MCUGA1UdEQQeMByCC2V4YW1w
bGUuY29tgg0qLmV4YW1wbGUuY29tMAoGCCqGSM49BAMCA0gAMEUCIQDUmYpwA1h+
PaQhJYgVr2ccWwaCtubhSNU+ZtnLcmEnMgIgNxofpJAlLvluTmOfo3xVVPm/trJF
KFDEnz+41AqpeT8=
-----END CERTIFICATE-----`;

const TEST_KEY = `-----BEGIN PRIVATE KEY-----
MIGHAgEAMBMGByqGSM49AgEGCCqGSM49AwEHBG0wawIBAQQg617uJa/x9+jaf9Ew
VQBrTnlLaQ7ZTAzqFgj/mSdf2eWhRANCAAQrgRjt9LuEbRpmC6mR1Cffl1fDdTmK
+d/n/jup2DAad4PwDu8DW+qqHRQNo7PXXczkg1bBhK3ptpndeknVAdFC
-----END PRIVATE KEY-----`;

const REGISTER_PAYLOAD = {
  agentVersion: 'test-3.0.0',
  systemInfo: {
    hostname: 'phase3.internal',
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
  calls: Array<{ method: string; params: Record<string, unknown> }>;
  setRpc: (handler: RpcHandler) => void;
}

const ok = { ok: true, output: 'ok' };

describe('Phase 3 master routes', () => {
  let h: TestHarness;

  beforeEach(async () => {
    h = await startHarness(`
[apps]
source = "local"
local_path = "${CATALOG_PATH.replace(/\\/g, '\\\\')}"
remote_url = "http://127.0.0.1:9/apps.json"
`);
  });

  afterEach(async () => {
    await h.close();
  });

  async function registerNode(): Promise<RegisteredNode> {
    const adminToken = await loginAsAdmin(h.baseUrl);
    const created = await apiJson<RegistrationTokenCreated>(h.baseUrl, '/api/nodes/registration-tokens', {
      method: 'POST',
      token: adminToken,
      body: { name: 'phase3-node', group: 'p3' },
    });
    const agent = connectAgent(h.baseUrl, { registrationToken: created.body.token });
    h.sockets.push(agent);
    await waitForConnect(agent);
    const ack = await emitAck<AgentAck>(agent, 'agent:register', REGISTER_PAYLOAD);
    expect(ack.ok).toBe(true);
    let current: RpcHandler = () => ({ ok: false, error: { code: 'method_not_found', message: 'unhandled' } });
    const calls: Array<{ method: string; params: Record<string, unknown> }> = [];
    agent.on(
      'rpc:exec',
      (request: { method: string; params: Record<string, unknown> }, callback: (response: unknown) => void) => {
        calls.push({ method: request.method, params: request.params });
        const result = current(request.method, request.params) as { ok?: unknown; error?: unknown } | undefined;
        if (result && result.ok === false && result.error) callback(result);
        else callback({ ok: true, data: result });
      },
    );
    return {
      adminToken,
      nodeId: ack.nodeId!,
      agent,
      calls,
      setRpc(handler: RpcHandler) {
        current = handler;
      },
    };
  }

  it('manages sites with runtime status, validation errors and disabling', async () => {
    const { adminToken, nodeId, setRpc, calls } = await registerNode();
    let applyFailure: string | null = null;
    const applied: Array<Record<string, unknown>> = [];
    const removed: string[] = [];
    setRpc((method, params) => {
      switch (method) {
        case 'sites.runtime.status':
          return { engine: 'nginx', installed: true, running: true, httpPort: 80, httpsPort: 443, image: 'nginx:1.27-alpine' };
        case 'sites.runtime.install':
        case 'sites.runtime.remove':
        case 'sites.reload':
          return ok;
        case 'sites.apply':
          if (applyFailure) return { ok: false, error: { code: 'config_invalid', message: applyFailure } };
          applied.push(params.site as Record<string, unknown>);
          return ok;
        case 'sites.remove':
          removed.push(String(params.id));
          return ok;
        default:
          return { ok: false, error: { code: 'method_not_found', message: 'unexpected' } };
      }
    });

    const runtime = await apiJson<{ runtime: { engine: string; running: boolean } }>(
      h.baseUrl,
      `/api/nodes/${nodeId}/sites/runtime`,
      { token: adminToken },
    );
    expect(runtime.status).toBe(200);
    expect(runtime.body.runtime).toMatchObject({ engine: 'nginx', running: true });

    const removedRuntime = await apiJson<{ ok: boolean }>(
      h.baseUrl,
      `/api/nodes/${nodeId}/sites/runtime/remove`,
      { method: 'POST', token: adminToken, body: {} },
    );
    expect(removedRuntime.status).toBe(200);
    expect(removedRuntime.body.ok).toBe(true);
    expect(calls.some((call) => call.method === 'sites.runtime.remove')).toBe(true);

    const created = await apiJson<{ site: { id: string; status: string; root: string; domains: string[] } }>(
      h.baseUrl,
      `/api/nodes/${nodeId}/sites`,
      {
        method: 'POST',
        token: adminToken,
        body: { name: 'web', domains: ['Example.COM'], type: 'static', ssl: false },
      },
    );
    expect(created.status).toBe(200);
    expect(created.body.site).toMatchObject({ status: 'applied', root: '/var/www/web', domains: ['example.com'] });
    expect(applied[0]).toMatchObject({ name: 'web', root: '/var/www/web', type: 'static' });

    const duplicate = await apiJson(h.baseUrl, `/api/nodes/${nodeId}/sites`, {
      method: 'POST',
      token: adminToken,
      body: { name: 'web', domains: ['other.example.com'], type: 'static' },
    });
    expect(duplicate.status).toBe(409);

    const invalid = await apiJson(h.baseUrl, `/api/nodes/${nodeId}/sites`, {
      method: 'POST',
      token: adminToken,
      body: { name: 'api', domains: ['api.example.com'], type: 'proxy', upstream: 'ftp://bad' },
    });
    expect(invalid.status).toBe(400);

    applyFailure = '配置校验失败: nginx: [emerg] bad upstream';
    const failed = await apiJson(h.baseUrl, `/api/nodes/${nodeId}/sites`, {
      method: 'POST',
      token: adminToken,
      body: { name: 'broken', domains: ['broken.example.com'], type: 'proxy', upstream: 'http://127.0.0.1:8080' },
    });
    expect(failed.status).toBe(422);
    const list = await apiJson<{ sites: Array<{ id: string; name: string; status: string; lastError: string }> }>(
      h.baseUrl,
      `/api/nodes/${nodeId}/sites`,
      { token: adminToken },
    );
    const broken = list.body.sites.find((site) => site.name === 'broken');
    expect(broken?.status).toBe('error');
    expect(broken?.lastError).toContain('nginx: [emerg]');

    applyFailure = null;
    const retried = await apiJson<{ site: { id: string; status: string } }>(h.baseUrl, `/api/sites/${broken!.id}/apply`, {
      method: 'POST',
      token: adminToken,
    });
    expect(retried.status).toBe(200);
    expect(retried.body.site.status).toBe('applied');

    const siteId = created.body.site.id;
    const updated = await apiJson<{ site: { upstream: string; type: string } }>(h.baseUrl, `/api/sites/${siteId}`, {
      method: 'PUT',
      token: adminToken,
      body: { name: 'web', domains: ['example.com'], type: 'proxy', upstream: 'http://127.0.0.1:9000' },
    });
    expect(updated.status).toBe(200);
    expect(updated.body.site).toMatchObject({ type: 'proxy', upstream: 'http://127.0.0.1:9000' });

    const disabled = await apiJson<{ site: { enabled: boolean; status: string } }>(h.baseUrl, `/api/sites/${siteId}/toggle`, {
      method: 'POST',
      token: adminToken,
      body: { enabled: false },
    });
    expect(disabled.status).toBe(200);
    expect(disabled.body.site).toMatchObject({ enabled: false, status: 'disabled' });
    expect(removed).toContain(siteId);

    const deleted = await apiJson(h.baseUrl, `/api/sites/${siteId}`, { method: 'DELETE', token: adminToken });
    expect(deleted.status).toBe(200);
    expect(calls.some((call) => call.method === 'sites.apply')).toBe(true);
  });

  it('uploads, deploys and guards certificates', async () => {
    const { adminToken, nodeId, setRpc } = await registerNode();
    const deployed: Array<{ id: string }> = [];
    setRpc((method, params) => {
      if (method === 'sites.certificates.deploy') {
        deployed.push({ id: String(params.id) });
        return ok;
      }
      if (method === 'sites.apply') return ok;
      if (method === 'sites.remove') return ok;
      return { ok: false, error: { code: 'method_not_found', message: 'unexpected' } };
    });

    const upload = await apiJson<{ certificate: { id: string; status: string; domains: string[]; certPem: string } }>(
      h.baseUrl,
      '/api/certificates/upload',
      { method: 'POST', token: adminToken, body: { name: 'wildcard', certPem: TEST_CERT, keyPem: TEST_KEY } },
    );
    expect(upload.status).toBe(200);
    expect(upload.body.certificate).toMatchObject({ status: 'valid', domains: ['example.com', '*.example.com'] });
    const certId = upload.body.certificate.id;

    const otherKey = `-----BEGIN PRIVATE KEY-----
MIGHAgEAMBMGByqGSM49AgEGCCqGSM49AwEHBG0wawIBAQQg0bl3vt4+EWMK/W/1
CKl3BRWNTJVdKy9rPQOL3jaUuIuhRANCAAQo30CbFk3dCtSTNLhYHMM9kzlawar0
LccsklO7Bh6lRxJ7/OPpqVbhhJkrEM9o1aceY35aEEY2NAWq4fRJmSDq
-----END PRIVATE KEY-----`;
    const mismatch = await apiJson(h.baseUrl, '/api/certificates/upload', {
      method: 'POST',
      token: adminToken,
      body: { name: 'bad', certPem: TEST_CERT, keyPem: otherKey },
    });
    expect(mismatch.status).toBe(400);

    const deploy = await apiJson<{ deployment: { nodeId: string; fingerprint: string } }>(
      h.baseUrl,
      `/api/certificates/${certId}/deploy`,
      { method: 'POST', token: adminToken, body: { nodeId } },
    );
    expect(deploy.status).toBe(200);
    expect(deploy.body.deployment.nodeId).toBe(nodeId);
    expect(deployed).toEqual([{ id: certId }]);

    const sslSite = await apiJson<{ site: { id: string } }>(h.baseUrl, `/api/nodes/${nodeId}/sites`, {
      method: 'POST',
      token: adminToken,
      body: { name: 'secure', domains: ['www.example.com'], type: 'static', ssl: true, certificateId: certId },
    });
    expect(sslSite.status).toBe(200);

    const wrongDomain = await apiJson(h.baseUrl, `/api/nodes/${nodeId}/sites`, {
      method: 'POST',
      token: adminToken,
      body: { name: 'other', domains: ['example.org'], type: 'static', ssl: true, certificateId: certId },
    });
    expect(wrongDomain.status).toBe(400);

    const inUse = await apiJson(h.baseUrl, `/api/certificates/${certId}`, { method: 'DELETE', token: adminToken });
    expect(inUse.status).toBe(409);

    const detail = await apiJson<{ certificate: { deployments: unknown[]; challenges: unknown[] } }>(
      h.baseUrl,
      `/api/certificates/${certId}`,
      { token: adminToken },
    );
    expect(detail.body.certificate.deployments).toHaveLength(1);
    expect(detail.body.certificate.challenges).toEqual([]);

    await apiJson(h.baseUrl, `/api/sites/${sslSite.body.site.id}`, { method: 'DELETE', token: adminToken });
    const deleted = await apiJson(h.baseUrl, `/api/certificates/${certId}`, { method: 'DELETE', token: adminToken });
    expect(deleted.status).toBe(200);
  });

  it('manages database instances, sql operations and backup downloads', async () => {
    const { adminToken, nodeId, setRpc, calls } = await registerNode();
    const backupData = Buffer.from('compressed-backup-bytes');
    let executedSql: Array<{ method: string; params: Record<string, unknown> }> = [];
    setRpc((method, params) => {
      switch (method) {
        case 'dbms.instances.create':
          return { containerId: 'container-123', containerName: `xekipanel-db-${String(params.name)}`, volumeName: `xekipanel-db-${String(params.name)}-data`, image: 'mysql:8.4' };
        case 'dbms.test':
          return { ok: true, version: '8.4.0', info: { characterSet: 'utf8mb4' } };
        case 'dbms.databases.list':
          executedSql.push({ method, params });
          return { items: [{ name: 'app', sizeBytes: 1024 }], supported: true };
        case 'dbms.databases.create':
        case 'dbms.databases.drop':
        case 'dbms.users.create':
        case 'dbms.users.password':
        case 'dbms.users.drop':
          executedSql.push({ method, params });
          return { ok: true };
        case 'dbms.users.list':
          return { items: [{ username: 'appuser', host: '%' }], supported: true };
        case 'dbms.backups.list':
          return { items: [{ name: '20261219-100000-app.sql.gz', size: backupData.length, createdAt: Date.now() }], supported: true };
        case 'dbms.backups.create':
          return { name: '20261219-100000-app.sql.gz', size: backupData.length, createdAt: Date.now() };
        case 'dbms.backups.delete':
          return { ok: true };
        case 'dbms.backups.chunk': {
          const offset = Number(params.offset);
          const length = Number(params.length);
          const slice = backupData.subarray(offset, offset + length);
          return { data: slice.toString('base64'), eof: offset + slice.length >= backupData.length, size: backupData.length };
        }
        case 'docker.containers.start':
        case 'docker.containers.stop':
        case 'docker.containers.restart':
        case 'docker.containers.remove':
        case 'docker.volumes.remove':
          return { ok: true };
        default:
          return { ok: false, error: { code: 'method_not_found', message: `unexpected ${method}` } };
      }
    });

    const external = await apiJson<{ instance: { id: string; kind: string; engine: string } }>(
      h.baseUrl,
      `/api/nodes/${nodeId}/databases/external`,
      {
        method: 'POST',
        token: adminToken,
        body: { name: 'legacy', engine: 'mysql', host: '10.0.0.5', port: 3306, username: 'root', password: 'secret' },
      },
    );
    expect(external.status).toBe(200);
    expect(external.body.instance).toMatchObject({ kind: 'external', engine: 'mysql' });
    const externalId = external.body.instance.id;

    const test = await apiJson<{ ok: boolean; version: string }>(h.baseUrl, `/api/databases/${externalId}/test`, {
      method: 'POST',
      token: adminToken,
      body: {},
    });
    expect(test.status).toBe(200);
    expect(test.body).toMatchObject({ ok: true, version: '8.4.0' });

    const createdDb = await apiJson(h.baseUrl, `/api/databases/${externalId}/databases`, {
      method: 'POST',
      token: adminToken,
      body: { name: 'newdb' },
    });
    expect(createdDb.status).toBe(200);
    const badDb = await apiJson(h.baseUrl, `/api/databases/${externalId}/databases`, {
      method: 'POST',
      token: adminToken,
      body: { name: 'drop table;' },
    });
    expect(badDb.status).toBe(400);

    const users = await apiJson<{ items: Array<{ username: string }> }>(h.baseUrl, `/api/databases/${externalId}/users`, {
      token: adminToken,
    });
    expect(users.body.items[0]?.username).toBe('appuser');
    const createUser = await apiJson(h.baseUrl, `/api/databases/${externalId}/users`, {
      method: 'POST',
      token: adminToken,
      body: { username: 'newuser', password: 'StrongPass123', database: 'newdb' },
    });
    expect(createUser.status).toBe(200);

    const backup = await apiJson<{ backup: { name: string } }>(h.baseUrl, `/api/databases/${externalId}/backups`, {
      method: 'POST',
      token: adminToken,
      body: { database: 'newdb' },
    });
    expect(backup.status).toBe(200);
    const backupName = backup.body.backup.name;
    const ticket = await apiJson<{ url: string }>(
      h.baseUrl,
      `/api/databases/${externalId}/backups/${backupName}/download-ticket`,
      { method: 'POST', token: adminToken, body: {} },
    );
    expect(ticket.status).toBe(200);
    const download = await fetch(`${h.baseUrl}${ticket.body.url}`);
    expect(download.status).toBe(200);
    expect(Buffer.from(await download.arrayBuffer()).equals(backupData)).toBe(true);
    const backupList = await apiJson<{ items: unknown[]; supported: boolean }>(h.baseUrl, `/api/databases/${externalId}/backups`, {
      token: adminToken,
    });
    expect(backupList.body.supported).toBe(true);
    expect(backupList.body.items).toHaveLength(1);

    const dockerInstance = await apiJson<{ instance: { id: string; kind: string; containerName: string } }>(
      h.baseUrl,
      `/api/nodes/${nodeId}/databases/docker`,
      {
        method: 'POST',
        token: adminToken,
        body: { name: 'shop', engine: 'mysql', port: 3307, password: 'DockerPass123' },
      },
    );
    expect(dockerInstance.status).toBe(200);
    expect(dockerInstance.body.instance).toMatchObject({ kind: 'docker', containerName: 'xekipanel-db-shop' });
    const start = await apiJson(h.baseUrl, `/api/databases/${dockerInstance.body.instance.id}/action`, {
      method: 'POST',
      token: adminToken,
      body: { action: 'start' },
    });
    expect(start.status).toBe(200);
    const removed = await apiJson(h.baseUrl, `/api/databases/${dockerInstance.body.instance.id}?removeVolume=true`, {
      method: 'DELETE',
      token: adminToken,
    });
    expect(removed.status).toBe(200);
    expect(calls.some((call) => call.method === 'docker.containers.remove')).toBe(true);
    expect(calls.some((call) => call.method === 'docker.volumes.remove')).toBe(true);
    expect(executedSql.length).toBeGreaterThanOrEqual(1);
  });

  it('serves the local app catalog, installs compose templates and manages installed apps', async () => {
    const { adminToken, nodeId, setRpc, calls } = await registerNode();
    let composeStatus = 'running';
    setRpc((method, params) => {
      switch (method) {
        case 'docker.compose.deploy':
          return ok;
        case 'docker.compose.list':
          return {
            items: [{ name: params.name ?? 'app-redis', status: composeStatus, services: [], configFile: '', workingDir: '' }],
            total: 1,
          };
        case 'docker.compose.up':
        case 'docker.compose.stop':
        case 'docker.compose.down':
          return ok;
        default:
          return { ok: false, error: { code: 'method_not_found', message: `unexpected ${method}` } };
      }
    });

    const catalog = await apiJson<{ source: string; apps: Array<{ id: string }> }>(h.baseUrl, '/api/apps', {
      token: adminToken,
    });
    expect(catalog.status).toBe(200);
    expect(catalog.body.source).toBe('local');
    expect(catalog.body.apps.some((app) => app.id === 'redis')).toBe(true);

    const badInstall = await apiJson(h.baseUrl, `/api/nodes/${nodeId}/apps/install`, {
      method: 'POST',
      token: adminToken,
      body: { appId: 'redis', params: { port: 70000, password: 'pw' } },
    });
    expect(badInstall.status).toBe(400);

    const install = await apiJson<{ app: { id: string; status: string; projectName: string }; output: string }>(
      h.baseUrl,
      `/api/nodes/${nodeId}/apps/install`,
      {
        method: 'POST',
        token: adminToken,
        body: { appId: 'redis', params: { port: 6380, password: 'p@ss"word\\1' } },
      },
    );
    expect(install.status).toBe(200);
    expect(install.body.app).toMatchObject({ status: 'running', projectName: 'app-redis' });
    const deployCall = calls.find((call) => call.method === 'docker.compose.deploy');
    const composeContent = String(deployCall?.params.content ?? '');
    expect(composeContent).toContain('"--requirepass", "p@ss\\"word\\\\1"');
    expect(composeContent).toContain('- "6380:6379"');

    const duplicate = await apiJson(h.baseUrl, `/api/nodes/${nodeId}/apps/install`, {
      method: 'POST',
      token: adminToken,
      body: { appId: 'redis', params: { port: 6381, password: 'another' } },
    });
    expect(duplicate.status).toBe(409);

    composeStatus = 'stopped';
    const installed = await apiJson<{ items: Array<{ id: string; status: string }> }>(
      h.baseUrl,
      `/api/nodes/${nodeId}/apps/installed`,
      { token: adminToken },
    );
    expect(installed.body.items[0]).toMatchObject({ status: 'stopped' });

    const appId = install.body.app.id;
    for (const action of ['up', 'stop', 'down']) {
      const result = await apiJson<{ ok: boolean }>(h.baseUrl, `/api/node-apps/${appId}/action`, {
        method: 'POST',
        token: adminToken,
        body: { action },
      });
      expect(result.status).toBe(200);
    }
    const deleted = await apiJson(h.baseUrl, `/api/node-apps/${appId}`, { method: 'DELETE', token: adminToken });
    expect(deleted.status).toBe(200);
    expect(calls.some((call) => call.method === 'docker.compose.down')).toBe(true);
    const after = await apiJson<{ items: unknown[] }>(h.baseUrl, `/api/nodes/${nodeId}/apps/installed`, {
      token: adminToken,
    });
    expect(after.body.items).toHaveLength(0);
  });

  it('edits site configuration on top of generated templates and merges later changes', async () => {
    const { adminToken, nodeId, setRpc } = await registerNode();
    let upstream = 'http://127.0.0.1:8000';
    let applyFailure: string | null = null;
    const appliedContents: string[] = [];
    setRpc((method, params) => {
      if (method === 'sites.apply' || method === 'sites.remove') return ok;
      if (method === 'sites.config.preview') {
        const site = params.site as { domains: string[]; upstream: string };
        return {
          engine: 'nginx',
          content: `server {\n    listen 80;\n    server_name ${site.domains.join(' ')};\n    location / {\n        proxy_pass ${site.upstream};\n    }\n}\n`,
        };
      }
      if (method === 'sites.config.apply') {
        if (applyFailure) return { ok: false, error: { code: 'config_invalid', message: applyFailure } };
        appliedContents.push(String(params.content));
        return ok;
      }
      return { ok: false, error: { code: 'method_not_found', message: 'unexpected' } };
    });

    const created = await apiJson<{ site: { id: string; hasCustomConfig: boolean; configConflict: boolean } }>(
      h.baseUrl,
      `/api/nodes/${nodeId}/sites`,
      {
        method: 'POST',
        token: adminToken,
        body: { name: 'custom-web', domains: ['custom.example.com'], type: 'proxy', upstream },
      },
    );
    expect(created.status).toBe(200);
    expect(created.body.site).toMatchObject({ hasCustomConfig: false, configConflict: false });
    const siteId = created.body.site.id;

    const initial = await apiJson<{
      config: { generated: string; custom: string | null; effective: string; baseHash: string; revision: number };
    }>(h.baseUrl, `/api/sites/${siteId}/config`, { token: adminToken });
    expect(initial.status).toBe(200);
    expect(initial.body.config.custom).toBeNull();

    const customized = initial.body.config.generated
      .replace('listen 80;', 'listen 8080;')
      .replace('    }\n}', '    }\n    # keep custom comment\n}');
    const saved = await apiJson<{ site: { hasCustomConfig: boolean; status: string } }>(
      h.baseUrl,
      `/api/sites/${siteId}/config`,
      {
        method: 'PUT',
        token: adminToken,
        body: {
          content: customized,
          expectedRevision: initial.body.config.revision,
          baseHash: initial.body.config.baseHash,
        },
      },
    );
    expect(saved.status).toBe(200);
    expect(saved.body.site).toMatchObject({ hasCustomConfig: true, status: 'applied' });
    expect(appliedContents.at(-1)).toBe(customized);

    upstream = 'http://127.0.0.1:9000';
    const updated = await apiJson<{ site: { hasCustomConfig: boolean; status: string } }>(
      h.baseUrl,
      `/api/sites/${siteId}`,
      {
        method: 'PUT',
        token: adminToken,
        body: { name: 'custom-web', domains: ['custom.example.com'], type: 'proxy', upstream },
      },
    );
    expect(updated.status).toBe(200);
    expect(updated.body.site).toMatchObject({ hasCustomConfig: true, status: 'applied' });
    expect(appliedContents.at(-1)).toContain('listen 8080;');
    expect(appliedContents.at(-1)).toContain('proxy_pass http://127.0.0.1:9000;');
    expect(appliedContents.at(-1)).toContain('# keep custom comment');

    const current = await apiJson<{
      config: { effective: string; baseHash: string; revision: number; conflict: boolean };
    }>(h.baseUrl, `/api/sites/${siteId}/config`, { token: adminToken });
    expect(current.body.config.conflict).toBe(false);
    const conflicting = current.body.config.effective.replace(
      'proxy_pass http://127.0.0.1:9000;',
      'proxy_pass http://127.0.0.1:7000;',
    );
    const conflictSave = await apiJson(h.baseUrl, `/api/sites/${siteId}/config`, {
      method: 'PUT',
      token: adminToken,
      body: {
        content: conflicting,
        expectedRevision: current.body.config.revision,
        baseHash: current.body.config.baseHash,
      },
    });
    expect(conflictSave.status).toBe(200);

    upstream = 'http://127.0.0.1:9100';
    const conflictUpdate = await apiJson<{ error: { code: string } }>(h.baseUrl, `/api/sites/${siteId}`, {
      method: 'PUT',
      token: adminToken,
      body: { name: 'custom-web', domains: ['custom.example.com'], type: 'proxy', upstream },
    });
    expect(conflictUpdate.status).toBe(409);
    expect(conflictUpdate.body.error.code).toBe('site_config_conflict');

    const conflicted = await apiJson<{
      config: { generated: string; custom: string; effective: string | null; conflict: boolean; revision: number; baseHash: string };
    }>(h.baseUrl, `/api/sites/${siteId}/config`, { token: adminToken });
    expect(conflicted.body.config.conflict).toBe(true);
    expect(conflicted.body.config.effective).toBeNull();

    const resolvedContent = conflicted.body.config.generated.replace(
      'proxy_pass http://127.0.0.1:9100;',
      'proxy_pass http://127.0.0.1:7100;',
    );
    const resolved = await apiJson<{ site: { status: string; configConflict: boolean } }>(
      h.baseUrl,
      `/api/sites/${siteId}/config`,
      {
        method: 'PUT',
        token: adminToken,
        body: {
          content: resolvedContent,
          expectedRevision: conflicted.body.config.revision,
          baseHash: conflicted.body.config.baseHash,
        },
      },
    );
    expect(resolved.status).toBe(200);
    expect(resolved.body.site).toMatchObject({ status: 'applied', configConflict: false });

    const beforeFailure = await apiJson<{
      config: { custom: string; revision: number; baseHash: string };
    }>(h.baseUrl, `/api/sites/${siteId}/config`, { token: adminToken });
    applyFailure = '配置校验失败: nginx: [emerg] bad directive';
    const failedSave = await apiJson<{ error: { code: string; message: string } }>(
      h.baseUrl,
      `/api/sites/${siteId}/config`,
      {
        method: 'PUT',
        token: adminToken,
        body: {
          content: `${beforeFailure.body.config.custom}\n# not applied\n`,
          expectedRevision: beforeFailure.body.config.revision,
          baseHash: beforeFailure.body.config.baseHash,
        },
      },
    );
    expect(failedSave.status).toBe(422);
    expect(failedSave.body.error.code).toBe('site_apply_failed');
    const afterFailure = await apiJson<{
      config: { custom: string; revision: number };
    }>(h.baseUrl, `/api/sites/${siteId}/config`, { token: adminToken });
    expect(afterFailure.body.config.revision).toBe(beforeFailure.body.config.revision);
    expect(afterFailure.body.config.custom).toBe(beforeFailure.body.config.custom);

    applyFailure = null;
    const reset = await apiJson<{ site: { hasCustomConfig: boolean; status: string } }>(
      h.baseUrl,
      `/api/sites/${siteId}/config/reset`,
      {
        method: 'POST',
        token: adminToken,
        body: { expectedRevision: afterFailure.body.config.revision },
      },
    );
    expect(reset.status).toBe(200);
    expect(reset.body.site).toMatchObject({ hasCustomConfig: false, status: 'applied' });
    expect(appliedContents.at(-1)).toContain('proxy_pass http://127.0.0.1:9100;');
    expect(appliedContents.at(-1)).not.toContain('[emerg]');
  });
});
