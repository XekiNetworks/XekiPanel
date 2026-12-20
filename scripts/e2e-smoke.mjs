#!/usr/bin/env node
import { execFileSync, spawn } from 'node:child_process';
import { createHash, createHmac } from 'node:crypto';
import { createServer as createHttpServer } from 'node:http';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SKIP_BUILD = process.env.E2E_SKIP_BUILD === '1';
const KEEP = process.env.E2E_KEEP === '1';
const LOG = (message) => console.log(`[e2e] ${message}`);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const E2E_CERT = `-----BEGIN CERTIFICATE-----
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

const E2E_KEY = `-----BEGIN PRIVATE KEY-----
MIGHAgEAMBMGByqGSM49AgEGCCqGSM49AwEHBG0wawIBAQQg617uJa/x9+jaf9Ew
VQBrTnlLaQ7ZTAzqFgj/mSdf2eWhRANCAAQrgRjt9LuEbRpmC6mR1Cffl1fDdTmK
+d/n/jup2DAad4PwDu8DW+qqHRQNo7PXXczkg1bBhK3ptpndeknVAdFC
-----END PRIVATE KEY-----`;

function totpCode(secret) {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  let bits = 0;
  let value = 0;
  const bytes = [];
  for (const char of secret.toUpperCase().replace(/=+$/g, '')) {
    const index = alphabet.indexOf(char);
    if (index < 0) throw new Error('invalid base32 secret');
    value = (value << 5) | index;
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 1000 / 30)));
  const digest = createHmac('sha1', Buffer.from(bytes)).update(counter).digest();
  const offset = digest[digest.length - 1] & 0x0f;
  const binary =
    ((digest[offset] & 0x7f) << 24) |
    ((digest[offset + 1] & 0xff) << 16) |
    ((digest[offset + 2] & 0xff) << 8) |
    (digest[offset + 3] & 0xff);
  return String(binary % 1_000_000).padStart(6, '0');
}

function run(command, args, options = {}) {
  execFileSync(command, args, { cwd: ROOT, stdio: 'inherit', ...options });
}

function buildIfNeeded() {
  if (SKIP_BUILD) {
    if (!existsSync(path.join(ROOT, 'apps/master/dist/main.js'))) {
      throw new Error('apps/master/dist/main.js missing; run without E2E_SKIP_BUILD or run pnpm build first');
    }
    return;
  }
  LOG('building protocol, master and agent binaries');
  run('pnpm', ['build:protocol']);
  run('pnpm', ['--filter', '@xekipanel/master', 'build']);
  run('bash', ['scripts/build-agent.sh']);
}

function getFreePort() {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      server.close(() => resolve(port));
    });
  });
}

async function waitFor(description, check, timeoutMs = 15_000, intervalMs = 150) {
  const started = Date.now();
  let lastError;
  while (Date.now() - started < timeoutMs) {
    try {
      const value = await check();
      if (value) return value;
    } catch (error) {
      lastError = error;
    }
    await sleep(intervalMs);
  }
  throw new Error(`Timed out waiting for ${description}${lastError ? `: ${lastError.message}` : ''}`);
}

async function requestJson(baseUrl, pathname, options = {}) {
  const headers = { Accept: 'application/json' };
  if (options.body !== undefined) headers['Content-Type'] = 'application/json';
  if (options.token) headers.Authorization = `Bearer ${options.token}`;
  const response = await fetch(`${baseUrl}${pathname}`, {
    method: options.method ?? 'GET',
    headers,
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
  });
  const text = await response.text();
  let body = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = text;
  }
  return { status: response.status, body };
}

function startProcess(command, args, env, logs, label) {
  const child = spawn(command, args, {
    cwd: ROOT,
    env: { ...process.env, ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout.on('data', (chunk) => logs.push(`[${label}] ${chunk}`));
  child.stderr.on('data', (chunk) => logs.push(`[${label}] ${chunk}`));
  return child;
}

async function stopProcess(child) {
  if (!child || child.exitCode !== null) return;
  child.kill('SIGTERM');
  await Promise.race([
    new Promise((resolve) => child.once('exit', resolve)),
    sleep(3000).then(() => {
      if (child.exitCode === null) child.kill('SIGKILL');
    }),
  ]);
}

async function main() {
  buildIfNeeded();
  const arch = process.arch === 'arm64' ? 'arm64' : 'amd64';
  const agentBinary = path.join(ROOT, 'apps/master/agent-dist', `xekipanel-agent-linux-${arch}`);
  if (!existsSync(agentBinary)) throw new Error(`agent binary missing: ${agentBinary}`);

  const workDir = mkdtempSync(path.join(tmpdir(), 'xekipanel-e2e-'));
  chmodSync(workDir, 0o700);
  mkdirSync(path.join(workDir, 'files'), { recursive: true });
  const port = await getFreePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  const adminPassword = 'E2eAdminPass12345';
  const masterLogs = [];
  const agentLogs = [];
  let master;
  let agent;
  let mockServer = null;

  const masterConfig = `
[server]
host = "127.0.0.1"
port = ${port}
public_url = "${baseUrl}"
web_dir = "${path.join(ROOT, 'apps/web/dist')}"
trust_proxy = false
cors_origins = []

[security]
jwt_secret = ""
token_ttl_hours = 12
login_rate_limit_max = 200
login_rate_limit_window_minutes = 5

[database]
driver = "sqlite"
path = "${path.join(workDir, 'xekipanel.db')}"

[telemetry]
persist_interval_ms = 500
raw_hot_window_minutes = 15
rollup_bucket_minutes = 5
rollup_retention_days = 30
maintenance_interval_seconds = 3600
max_history_points = 240

[registration]
token_ttl_minutes = 30

[agent]
binary_dir = "${path.join(ROOT, 'apps/master/agent-dist')}"

[apps]
source = "local"
local_path = "${path.join(ROOT, 'catalog/apps.json')}"
remote_url = "https://raw.githubusercontent.com/XekiNetworks/XekiPanel/main/catalog/apps.json"

[alerts]
enabled = true
evaluation_interval_seconds = 2

[log]
level = "warn"
`;
  const masterConfigPath = path.join(workDir, 'master.toml');
  writeFileSync(masterConfigPath, masterConfig, { mode: 0o600 });

  try {
    master = startProcess(
      process.execPath,
      [path.join(ROOT, 'apps/master/dist/main.js')],
      {
        XEKIPANEL_MASTER_CONFIG: masterConfigPath,
        XEKIPANEL_ADMIN_USERNAME: 'admin',
        XEKIPANEL_ADMIN_PASSWORD: adminPassword,
      },
      masterLogs,
      'master',
    );
    await waitFor('master health', async () => (await requestJson(baseUrl, '/api/health')).status === 200);
    LOG(`master ready at ${baseUrl}`);

    const login = await requestJson(baseUrl, '/api/auth/login', {
      method: 'POST',
      body: { username: 'admin', password: adminPassword },
    });
    if (login.status !== 200 || !login.body?.token) throw new Error('admin login failed');
    const token = login.body.token;
    LOG('admin bootstrap + login ok');

    const created = await requestJson(baseUrl, '/api/nodes/registration-tokens', {
      method: 'POST',
      token,
      body: { name: 'e2e-node', group: 'e2e', region: 'local', tags: ['smoke'], ttlMinutes: 30 },
    });
    if (created.status !== 200) throw new Error(`create registration token failed: ${created.status}`);
    const registration = created.body;

    const installScript = await (await fetch(registration.installScriptUrl)).text();
    if (!installScript.includes(`REGISTRATION_TOKEN='${registration.token}'`)) {
      throw new Error('install script does not embed the registration token');
    }
    const checksumResponse = await fetch(`${baseUrl}/downloads/xekipanel-agent-linux-${arch}.sha256`);
    const expectedSha = (await checksumResponse.text()).trim();
    const actualSha = createHash('sha256').update(readFileSync(agentBinary)).digest('hex');
    if (expectedSha !== actualSha) throw new Error('downloadable agent checksum mismatch');
    LOG('install script + agent download checksum ok');

    const agentConfigPath = path.join(workDir, 'agent.toml');
    writeFileSync(
      agentConfigPath,
      `[server]
url = "${baseUrl}"
insecure_skip_verify = false

[agent]
name = ""
data_dir = "${path.join(workDir, 'agent-data')}"
heartbeat_interval_seconds = 5
telemetry_interval_seconds = 1

[pty]
enabled = true
shell = "/bin/bash"
max_sessions = 8

[files]
root = "${path.join(workDir, 'files')}"
max_edit_bytes = 2097152
trash_dir = "${path.join(workDir, 'trash')}"

[docker]
enabled = true
socket = "unix:///var/run/docker.sock"
compose_dir = "${path.join(workDir, 'compose')}"
command_timeout_seconds = 60

[sites]
enabled = true
engine = "nginx"
data_dir = "${path.join(workDir, 'sites')}"
http_port = 80
https_port = 443

[databases]
enabled = true
backup_dir = "${path.join(workDir, 'db-backups')}"

[ssh]
enabled = true
config_path = "/etc/ssh/sshd_config"
dropin_dir = "/etc/ssh/sshd_config.d"

[log]
level = "info"

[auth]
registration_token = "${registration.token}"
`,
      { mode: 0o600 },
    );

    agent = startProcess(agentBinary, ['--config', agentConfigPath], {}, agentLogs, 'agent');
    const onlineNode = await waitFor('agent registration online', async () => {
      const response = await requestJson(baseUrl, '/api/nodes', { token });
      return response.body?.nodes?.find((node) => node.status === 'online');
    });
    const nodeId = onlineNode.id;
    LOG(`agent registered as ${nodeId}`);

    const reused = await requestJson(baseUrl, '/api/nodes/registration-tokens', {
      method: 'POST',
      token,
      body: { name: 'unused' },
    });
    if (reused.status !== 200) throw new Error('failed to create second token');
    if (!existsSync(path.join(workDir, 'agent-data/credentials.toml'))) {
      throw new Error('agent did not persist credentials');
    }
    if (statSync(path.join(workDir, 'agent-data/credentials.toml')).mode & 0o077) {
      throw new Error('credentials file is readable by group/others');
    }
    if (readFileSync(agentConfigPath, 'utf8').includes(registration.token)) {
      throw new Error('one-time registration token was not cleared from agent config');
    }
    LOG('one-time token consumed, credentials persisted with 0600');

    await waitFor('telemetry history sample', async () => {
      const response = await requestJson(baseUrl, `/api/nodes/${nodeId}/telemetry/history?range=15m`, { token });
      return response.status === 200 && response.body.points.length >= 1;
    });
    LOG('telemetry ingest + persistence ok');

    const processes = await requestJson(baseUrl, `/api/nodes/${nodeId}/processes?limit=5`, { token });
    if (processes.status !== 200 || !Array.isArray(processes.body.items) || processes.body.items.length === 0) {
      throw new Error('process RPC failed');
    }
    const ports = await requestJson(baseUrl, `/api/nodes/${nodeId}/ports`, { token });
    if (ports.status !== 200 || !Array.isArray(ports.body.items)) throw new Error('ports RPC failed');
    const protectedKill = await requestJson(baseUrl, `/api/nodes/${nodeId}/processes/kill`, {
      method: 'POST',
      token,
      body: { pid: 1, signal: 'SIGTERM' },
    });
    if (protectedKill.status !== 400) throw new Error('pid 1 kill guard failed');
    LOG(`RPC ok (${processes.body.total} processes, ${ports.body.total} listening ports)`);

    const socketModule = await import(
      pathToFileURL(path.join(ROOT, 'apps/master/node_modules/socket.io-client/build/esm/index.js')).href
    );
    const client = socketModule.io(`${baseUrl}/client`, { auth: { token }, transports: ['websocket'], reconnection: false });
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('client socket connect timeout')), 5000);
      client.once('connect', () => {
        clearTimeout(timer);
        resolve();
      });
      client.once('connect_error', (error) => {
        clearTimeout(timer);
        reject(error);
      });
    });

    const sessionId = `e2e_pty_${Date.now()}`;
    const marker = `ARCO_E2E_${Date.now()}`;
    let output = '';
    client.on('stream:pty:data', (message) => {
      if (message.sessionId !== sessionId) return;
      output += Buffer.from(message.data, 'base64').toString('utf8');
    });
    const openAck = await new Promise((resolve) => {
      client.emit('stream:pty:open', { sessionId, nodeId, cols: 100, rows: 30 }, resolve);
    });
    if (!openAck?.ok) throw new Error(`pty open failed: ${JSON.stringify(openAck)}`);
    client.emit('stream:pty:input', { sessionId, data: Buffer.from(`echo ${marker}\r`).toString('base64') });
    await waitFor('PTY command output', async () => output.includes(marker), 8000);
    client.emit('stream:pty:close', { sessionId });
    client.disconnect();
    LOG('PTY stream round-trip ok');

    // Phase 2: online file manager (chunked upload, ticket download, archive, trash).
    const filesRoot = path.join(workDir, 'files');
    const fileApi = async (method, pathname, body, headers = {}) => {
      const h = { ...headers };
      let payload = body;
      if (body !== undefined && !(body instanceof Uint8Array) && !Buffer.isBuffer(body) && typeof body !== 'string') {
        h['Content-Type'] = 'application/json';
        payload = JSON.stringify(body);
      }
      const response = await fetch(`${baseUrl}${pathname}`, {
        method,
        headers: { Authorization: `Bearer ${token}`, ...h },
        body: payload,
      });
      const text = await response.text();
      let data;
      try {
        data = text ? JSON.parse(text) : null;
      } catch {
        data = text;
      }
      return { status: response.status, body: data };
    };
    const meta = await fileApi('GET', `/api/nodes/${nodeId}/files/meta`);
    if (meta.status !== 200 || meta.body.root !== filesRoot) throw new Error('files.meta mismatch');
    if ((await fileApi('POST', `/api/nodes/${nodeId}/files/mkdir`, { path: path.join(filesRoot, 'docs') })).status !== 200) {
      throw new Error('files.mkdir failed');
    }
    const filePayload = Buffer.from('hello phase2 from e2e\n'.repeat(500));
    const uploadResult = await fileApi(
      'POST',
      `/api/nodes/${nodeId}/files/upload?path=${encodeURIComponent(path.join(filesRoot, 'docs/note.txt'))}&overwrite=false`,
      filePayload,
      { 'Content-Type': 'application/octet-stream' },
    );
    if (uploadResult.status !== 200) throw new Error(`upload failed: ${uploadResult.status}`);
    const ticket = await fileApi('POST', `/api/nodes/${nodeId}/files/download-ticket`, {
      path: path.join(filesRoot, 'docs/note.txt'),
    });
    const downloaded = Buffer.from(await (await fetch(`${baseUrl}${ticket.body.url}`)).arrayBuffer());
    if (!downloaded.equals(filePayload)) throw new Error('downloaded file content mismatch');
    const compressed = await fileApi('POST', `/api/nodes/${nodeId}/files/compress`, {
      path: path.join(filesRoot, 'docs'),
      format: 'tar.gz',
      destination: path.join(filesRoot, 'docs.tar.gz'),
    });
    if (compressed.status !== 200) throw new Error('compress failed');
    const extracted = await fileApi('POST', `/api/nodes/${nodeId}/files/extract`, {
      path: path.join(filesRoot, 'docs.tar.gz'),
      destination: path.join(filesRoot, 'restored'),
    });
    if (extracted.status !== 200) throw new Error('extract failed');
    const deleted = await fileApi('POST', `/api/nodes/${nodeId}/files/delete`, { path: path.join(filesRoot, 'docs') });
    if (deleted.status !== 200) throw new Error('trash delete failed');
    const restored = await fileApi('POST', `/api/nodes/${nodeId}/files/trash/restore`, { id: deleted.body.id });
    if (restored.status !== 200) throw new Error('trash restore failed');
    const trash = await fileApi('GET', `/api/nodes/${nodeId}/files/trash`);
    if (trash.status !== 200 || trash.body.total !== 0) throw new Error('trash should be empty after restore');
    const multiArchive = path.join(filesRoot, 'multi.tar.gz');
    const multiCompress = await fileApi('POST', `/api/nodes/${nodeId}/files/compress-batch`, {
      paths: [path.join(filesRoot, 'docs/note.txt'), path.join(filesRoot, 'docs')],
      format: 'tar.gz',
      destination: multiArchive,
    });
    if (multiCompress.status !== 200 || multiCompress.body.path !== multiArchive) {
      throw new Error(`batch compress failed: ${multiCompress.status} ${JSON.stringify(multiCompress.body)}`);
    }
    const multiExtract = await fileApi('POST', `/api/nodes/${nodeId}/files/extract`, {
      path: multiArchive,
      destination: path.join(filesRoot, 'multi-out'),
    });
    if (
      multiExtract.status !== 200 ||
      !existsSync(path.join(filesRoot, 'multi-out/note.txt')) ||
      !existsSync(path.join(filesRoot, 'multi-out/docs/note.txt'))
    ) {
      throw new Error('batch compress archive content mismatch');
    }
    LOG('file manager upload/download/archive/trash/batch compress ok');

    // Phase 2: scheduled task manual run + execution history.
    const taskCreated = await fileApi('POST', `/api/nodes/${nodeId}/tasks`, {
      name: 'e2e-echo',
      kind: 'shell',
      cronExpr: '*/5 * * * *',
      script: 'echo E2E_TASK_OK; uname -s',
      timeoutSeconds: 15,
      enabled: true,
    });
    if (taskCreated.status !== 200) throw new Error('task create failed');
    const taskRun = await fileApi('POST', `/api/tasks/${taskCreated.body.task.id}/run`);
    if (taskRun.status !== 200 || taskRun.body.execution.status !== 'success' || !taskRun.body.execution.output.includes('E2E_TASK_OK')) {
      throw new Error(`task run failed: ${JSON.stringify(taskRun.body)}`);
    }
    const taskHistory = await fileApi('GET', `/api/tasks/${taskCreated.body.task.id}/executions`);
    if (taskHistory.status !== 200 || taskHistory.body.executions.length !== 1) throw new Error('task history mismatch');
    await fileApi('DELETE', `/api/tasks/${taskCreated.body.task.id}`);
    LOG('scheduled task manual run + history ok');

    // Phase 2: Docker APIs are verified only when a daemon is reachable; read-only probes keep existing containers untouched.
    const dockerList = await fileApi('GET', `/api/nodes/${nodeId}/docker/containers`);
    if (dockerList.status === 200) {
      const running = dockerList.body.items.find((item) => item.state === 'running');
      let logBytes = 0;
      if (running) {
        const streamId = `e2e_logs_${Date.now()}`;
        const logsPromise = new Promise((resolve) => {
          const logClient = socketModule.io(`${baseUrl}/client`, { auth: { token }, transports: ['websocket'], reconnection: false });
          logClient.on('stream:logs:data', (message) => {
            if (message.streamId === streamId) logBytes += Buffer.from(message.data, 'base64').length;
          });
          logClient.on('connect', () => {
            logClient.emit(
              'stream:logs:start',
              { streamId, nodeId, source: 'container', target: running.id, tail: 20 },
              (ack) => {
                if (!ack?.ok) {
                  logClient.disconnect();
                  resolve(false);
                  return;
                }
                setTimeout(() => {
                  logClient.emit('stream:logs:close', { streamId });
                  logClient.disconnect();
                  resolve(true);
                }, 500);
              },
            );
          });
          setTimeout(() => resolve(false), 5000);
        });
        const opened = await logsPromise;
        if (opened) LOG(`Docker API reachable (${dockerList.body.total} containers, log stream ${logBytes} bytes)`);
        else LOG('Docker API reachable (container log stream skipped)');
      } else {
        LOG(`Docker API reachable (${dockerList.body.total} containers)`);
      }
    } else if (dockerList.status === 422) {
      LOG('Docker daemon not reachable on this host; Docker checks skipped');
    } else {
      throw new Error(`docker containers failed: ${dockerList.status}`);
    }

    // Phase 3: app catalog, certificates, web runtime status and database instance routes.
    const catalog = await fileApi('GET', '/api/apps');
    if (catalog.status !== 200 || catalog.body.source !== 'local' || !catalog.body.apps.some((app) => app.id === 'redis')) {
      throw new Error(`app catalog local source failed: ${catalog.status}`);
    }
    const missingApp = await fileApi('POST', `/api/nodes/${nodeId}/apps/install`, { appId: 'no-such-app', params: {} });
    if (missingApp.status !== 404) throw new Error(`expected app_not_found, got ${missingApp.status}`);
    LOG(`app catalog ok (${catalog.body.apps.length} apps, source=${catalog.body.source})`);

    const uploadCert = await fileApi('POST', '/api/certificates/upload', {
      name: 'e2e-cert',
      certPem: E2E_CERT,
      keyPem: E2E_KEY,
    });
    if (uploadCert.status !== 200 || uploadCert.body.certificate.status !== 'valid') {
      throw new Error(`certificate upload failed: ${uploadCert.status}`);
    }
    const certId = uploadCert.body.certificate.id;
    const deployCert = await fileApi('POST', `/api/certificates/${certId}/deploy`, { nodeId });
    if (deployCert.status !== 200) throw new Error(`certificate deploy failed: ${deployCert.status}`);
    if (!existsSync(path.join(workDir, 'sites/certs', certId, 'fullchain.pem'))) {
      throw new Error('deployed certificate file missing on agent');
    }
    const certDetail = await fileApi('GET', `/api/certificates/${certId}`);
    if (certDetail.status !== 200 || certDetail.body.certificate.deployments.length !== 1) {
      throw new Error('certificate deployment not recorded');
    }
    await fileApi('DELETE', `/api/certificates/${certId}`);
    LOG('certificate upload + deploy + cleanup ok');

    const runtimeRes = await fileApi('GET', `/api/nodes/${nodeId}/sites/runtime`);
    if (runtimeRes.status !== 200 || runtimeRes.body.runtime.engine !== 'nginx') {
      throw new Error(`sites runtime status failed: ${runtimeRes.status}`);
    }
    LOG(`sites runtime status ok (installed=${runtimeRes.body.runtime.installed}, running=${runtimeRes.body.runtime.running})`);

    const dbList = await fileApi('GET', `/api/nodes/${nodeId}/databases`);
    if (dbList.status !== 200 || dbList.body.instances.length !== 0) throw new Error('database instance list mismatch');
    const extDb = await fileApi('POST', `/api/nodes/${nodeId}/databases/external`, {
      name: 'e2e-ext',
      engine: 'mysql',
      host: '127.0.0.1',
      port: 1,
      username: 'root',
      password: 'x',
    });
    if (extDb.status !== 200) throw new Error(`database external create failed: ${extDb.status}`);
    const dbTest = await fileApi('POST', `/api/databases/${extDb.body.instance.id}/test`, {});
    if (dbTest.status === 200) throw new Error('expected closed-port database test to fail');
    const dbDelete = await fileApi('DELETE', `/api/databases/${extDb.body.instance.id}`);
    if (dbDelete.status !== 200) throw new Error('database instance delete failed');
    LOG('database instance routes ok');

    // Phase 4: RBAC, users, TOTP, audit logs, alerts, security, batch, backups and agent hot update.
    const viewerCreate = await fileApi('POST', '/api/users', {
      username: 'e2e-viewer',
      password: 'ViewerPass12345',
      role: 'viewer',
    });
    if (viewerCreate.status !== 200) throw new Error(`create viewer failed: ${viewerCreate.status}`);
    const viewerLogin = await requestJson(baseUrl, '/api/auth/login', {
      method: 'POST',
      body: { username: 'e2e-viewer', password: 'ViewerPass12345' },
    });
    if (viewerLogin.status !== 200 || !viewerLogin.body?.token) throw new Error('viewer login failed');
    const viewerToken = viewerLogin.body.token;
    if ((await requestJson(baseUrl, '/api/users', { token: viewerToken })).status !== 403) {
      throw new Error('viewer should be denied /api/users');
    }
    if ((await requestJson(baseUrl, '/api/audit-logs', { token: viewerToken })).status !== 403) {
      throw new Error('viewer should be denied /api/audit-logs');
    }
    if ((await requestJson(baseUrl, `/api/nodes/${nodeId}/processes?limit=1`, { token: viewerToken })).status !== 200) {
      throw new Error('viewer should be able to read nodes');
    }
    const viewerWrite = await requestJson(baseUrl, `/api/nodes/${nodeId}/files/mkdir`, {
      method: 'POST',
      token: viewerToken,
      body: { path: path.join(filesRoot, 'blocked') },
    });
    if (viewerWrite.status !== 403) throw new Error(`viewer write should be denied, got ${viewerWrite.status}`);

    const viewerClient = socketModule.io(`${baseUrl}/client`, {
      auth: { token: viewerToken },
      transports: ['websocket'],
      reconnection: false,
    });
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('viewer socket connect timeout')), 5000);
      viewerClient.once('connect', () => {
        clearTimeout(timer);
        resolve();
      });
      viewerClient.once('connect_error', (error) => {
        clearTimeout(timer);
        reject(error);
      });
    });
    const viewerPtyAck = await new Promise((resolve) => {
      const timer = setTimeout(() => resolve(null), 5000);
      viewerClient.emit('stream:pty:open', { sessionId: `e2e_viewer_${Date.now()}`, nodeId, cols: 100, rows: 30 }, (ack) => {
        clearTimeout(timer);
        resolve(ack);
      });
    });
    viewerClient.disconnect();
    if (!viewerPtyAck || viewerPtyAck.ok !== false || viewerPtyAck.error?.code !== 'permission_denied') {
      throw new Error(`viewer PTY should be denied: ${JSON.stringify(viewerPtyAck)}`);
    }

    const opsCreate = await fileApi('POST', '/api/users', {
      username: 'e2e-ops',
      password: 'OperatorPass12345',
      role: 'operator',
    });
    if (opsCreate.status !== 200) throw new Error(`create operator failed: ${opsCreate.status}`);
    const opsLogin = await requestJson(baseUrl, '/api/auth/login', {
      method: 'POST',
      body: { username: 'e2e-ops', password: 'OperatorPass12345' },
    });
    if (opsLogin.status !== 200) throw new Error('operator login failed');
    const opsToken = opsLogin.body.token;
    if ((await requestJson(baseUrl, '/api/users', { token: opsToken })).status !== 403) {
      throw new Error('operator should be denied /api/users');
    }
    const totpSetup = await requestJson(baseUrl, '/api/auth/2fa/setup', { method: 'POST', token: opsToken, body: {} });
    if (totpSetup.status !== 200 || !totpSetup.body?.secret || !String(totpSetup.body.qrDataUrl).startsWith('data:image/png;base64,')) {
      throw new Error(`TOTP setup failed: ${totpSetup.status}`);
    }
    const totpEnable = await requestJson(baseUrl, '/api/auth/2fa/enable', {
      method: 'POST',
      token: opsToken,
      body: { code: totpCode(totpSetup.body.secret) },
    });
    if (totpEnable.status !== 200 || totpEnable.body?.user?.totpEnabled !== true) {
      throw new Error(`TOTP enable failed: ${totpEnable.status} ${JSON.stringify(totpEnable.body)}`);
    }
    const totpMissing = await requestJson(baseUrl, '/api/auth/login', {
      method: 'POST',
      body: { username: 'e2e-ops', password: 'OperatorPass12345' },
    });
    if (totpMissing.status !== 401 || totpMissing.body?.error?.code !== 'totp_required') {
      throw new Error(`TOTP login challenge failed: ${totpMissing.status}`);
    }
    const totpLogin = await requestJson(baseUrl, '/api/auth/login', {
      method: 'POST',
      body: { username: 'e2e-ops', password: 'OperatorPass12345', totp: totpCode(totpSetup.body.secret) },
    });
    if (totpLogin.status !== 200) throw new Error(`TOTP login failed: ${totpLogin.status}`);
    const totpDisable = await requestJson(baseUrl, '/api/auth/2fa/disable', {
      method: 'POST',
      token: totpLogin.body.token,
      body: { code: totpCode(totpSetup.body.secret) },
    });
    if (totpDisable.status !== 200 || totpDisable.body?.user?.totpEnabled !== false) {
      throw new Error('TOTP disable failed');
    }
    if ((await requestJson(baseUrl, '/api/auth/login', {
      method: 'POST',
      body: { username: 'e2e-ops', password: 'OperatorPass12345' },
    })).status !== 200) {
      throw new Error('login after disabling TOTP failed');
    }
    LOG('RBAC + users + TOTP + viewer PTY block ok');

    // Mock S3 + webhook endpoint for Phase 4 alert and backup checks.
    const s3Objects = new Map();
    const webhookHits = [];
    mockServer = createHttpServer(async (req, res) => {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');
      if (url.pathname === '/webhook') {
        const chunks = [];
        for await (const chunk of req) chunks.push(Buffer.from(chunk));
        webhookHits.push({ headers: req.headers, body: Buffer.concat(chunks).toString('utf8') });
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end('{}');
        return;
      }
      const key = decodeURIComponent(url.pathname.replace(/^\/+/, ''));
      if (req.method === 'HEAD') {
        res.writeHead(200);
        res.end();
        return;
      }
      if (req.method === 'PUT') {
        const chunks = [];
        for await (const chunk of req) chunks.push(Buffer.from(chunk));
        s3Objects.set(key, Buffer.concat(chunks));
        res.writeHead(200, { ETag: '"e2e-etag"' });
        res.end();
        return;
      }
      if (req.method === 'GET') {
        const object = s3Objects.get(key);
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
        s3Objects.delete(key);
        res.writeHead(204);
        res.end();
        return;
      }
      res.writeHead(400);
      res.end();
    });
    await new Promise((resolve) => mockServer.listen(0, '127.0.0.1', resolve));
    const mockBase = `http://127.0.0.1:${mockServer.address().port}`;

    // Alerts: channel signing, rule lifecycle and live scheduler evaluation against agent telemetry.
    const alertStatus = await fileApi('GET', '/api/alerts/status');
    if (alertStatus.status !== 200 || alertStatus.body.enabled !== true) throw new Error('alerts status mismatch');
    const channel = await fileApi('POST', '/api/alerts/channels', {
      name: 'e2e-webhook',
      type: 'webhook',
      config: { url: `${mockBase}/webhook`, secret: 'e2e-secret' },
    });
    if (channel.status !== 200) throw new Error(`create alert channel failed: ${channel.status}`);
    const channelId = channel.body.channel.id;
    const channelTest = await fileApi('POST', `/api/alerts/channels/${channelId}/test`, {});
    if (channelTest.status !== 200) throw new Error(`alert channel test failed: ${channelTest.status}`);
    const hookHit = webhookHits.find((hit) => JSON.parse(hit.body).event === 'test');
    if (!hookHit) throw new Error('webhook was not delivered');
    const expectedSignature = `sha256=${createHmac('sha256', 'e2e-secret').update(hookHit.body).digest('hex')}`;
    if (hookHit.headers['x-xekipanel-signature'] !== expectedSignature) {
      throw new Error('webhook signature mismatch');
    }
    const rule = await fileApi('POST', '/api/alerts/rules', {
      name: 'e2e-cpu-always',
      metric: 'cpuPercent',
      operator: 'gt',
      threshold: -1,
      forSeconds: 0,
      severity: 'warning',
      nodeIds: [nodeId],
      channelIds: [channelId],
      enabled: true,
    });
    if (rule.status !== 200) throw new Error(`create alert rule failed: ${rule.status}`);
    const ruleId = rule.body.rule.id;
    const firingEvent = await waitFor(
      'alert rule firing event',
      async () => {
        const response = await fileApi('GET', '/api/alerts/events?status=firing&limit=50');
        return response.body?.events?.find((event) => event.ruleId === ruleId) ?? null;
      },
      12_000,
    );
    if (firingEvent.nodeId !== nodeId || firingEvent.status !== 'firing') throw new Error('unexpected alert event');
    const firingHook = webhookHits.find((hit) => JSON.parse(hit.body).event === 'firing');
    if (!firingHook || JSON.parse(firingHook.body).ruleId !== ruleId) throw new Error('firing notification missing');
    await fileApi('DELETE', `/api/alerts/rules/${ruleId}`);
    const allEvents = await fileApi('GET', '/api/alerts/events?limit=100');
    for (const event of allEvents.body?.events ?? []) {
      if (event.ruleId === ruleId) await fileApi('DELETE', `/api/alerts/events/${event.id}`);
    }
    await fileApi('DELETE', `/api/alerts/channels/${channelId}`);
    LOG('alert channel signing + rule evaluation + event cleanup ok');

    // Security status endpoints.
    const fwStatus = await fileApi('GET', `/api/nodes/${nodeId}/firewall`);
    if (fwStatus.status !== 200 || !['ufw', 'firewalld', 'none'].includes(fwStatus.body.backend)) {
      throw new Error(`firewall status failed: ${fwStatus.status}`);
    }
    const sshStatus = await fileApi('GET', `/api/nodes/${nodeId}/ssh`);
    if (sshStatus.status !== 200 || sshStatus.body.configPath !== '/etc/ssh/sshd_config') {
      throw new Error(`ssh status failed: ${sshStatus.status}`);
    }
    LOG(`security routes ok (firewall=${fwStatus.body.backend}, sshAvailable=${sshStatus.body.available})`);

    // Batch execute + file distribute across the live node.
    const batchExecute = await fileApi('POST', '/api/batch/execute', {
      nodeIds: [nodeId],
      script: 'echo E2E_BATCH_OK; uname -s',
      timeoutSeconds: 15,
    });
    if (
      batchExecute.status !== 200 ||
      batchExecute.body.results.length !== 1 ||
      !batchExecute.body.results[0].ok ||
      !batchExecute.body.results[0].output.includes('E2E_BATCH_OK')
    ) {
      throw new Error(`batch execute failed: ${JSON.stringify(batchExecute.body)}`);
    }
    const distributedContent = Buffer.from('distributed by e2e\n');
    const batchDistribute = await fileApi('POST', '/api/batch/distribute', {
      nodeIds: [nodeId],
      targetDir: filesRoot,
      filename: 'distributed.txt',
      contentBase64: distributedContent.toString('base64'),
      overwrite: true,
    });
    if (batchDistribute.status !== 200 || !batchDistribute.body.results[0]?.ok) {
      throw new Error(`batch distribute failed: ${JSON.stringify(batchDistribute.body)}`);
    }
    if (!readFileSync(path.join(filesRoot, 'distributed.txt')).equals(distributedContent)) {
      throw new Error('distributed file content mismatch');
    }
    LOG('batch execute + file distribute ok');

    // Backup repository + real agent archive + S3 streaming + download + cleanup.
    const repoCreate = await fileApi('POST', '/api/backup-repositories', {
      name: 'e2e-s3',
      endpoint: mockBase,
      region: 'us-east-1',
      bucket: 'backups',
      prefix: 'e2e',
      accessKeyId: 'e2e-key',
      secretKey: 'e2e-secret-key',
      forcePathStyle: true,
    });
    if (repoCreate.status !== 200) throw new Error(`create backup repository failed: ${repoCreate.status}`);
    const repoId = repoCreate.body.repository.id;
    if ((await fileApi('POST', `/api/backup-repositories/${repoId}/test`, {})).status !== 200) {
      throw new Error('backup repository test failed');
    }
    const backupCreate = await fileApi('POST', '/api/backups', {
      repositoryId: repoId,
      nodeId,
      path: path.join(filesRoot, 'docs'),
      name: 'e2e-docs',
    });
    if (backupCreate.status !== 200) {
      throw new Error(`backup create failed: ${backupCreate.status} ${JSON.stringify(backupCreate.body)}`);
    }
    const backupRecord = backupCreate.body.record;
    const storedBackup = s3Objects.get(`backups/${backupRecord.objectKey}`);
    if (!storedBackup || storedBackup.length !== backupRecord.size) throw new Error('S3 object missing or size mismatch');
    const backupDownload = await fetch(`${baseUrl}/api/backups/${backupRecord.id}/download`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    const backupBytes = Buffer.from(await backupDownload.arrayBuffer());
    if (
      backupDownload.status !== 200 ||
      backupBytes.length !== backupRecord.size ||
      backupBytes[0] !== 0x1f ||
      backupBytes[1] !== 0x8b
    ) {
      throw new Error(`backup download failed: ${backupDownload.status} ${backupBytes.length}`);
    }
    if ((await fileApi('DELETE', `/api/backups/${backupRecord.id}`)).status !== 200 || s3Objects.size !== 0) {
      throw new Error('backup delete failed');
    }
    if ((await fileApi('DELETE', `/api/backup-repositories/${repoId}`)).status !== 200) {
      throw new Error('backup repository delete failed');
    }
    LOG(`backup archive + S3 stream + download ok (${backupRecord.size} bytes)`);

    const auditLogs = await fileApi('GET', '/api/audit-logs?limit=100');
    if (
      auditLogs.status !== 200 ||
      auditLogs.body.total < 3 ||
      !auditLogs.body.logs.some((entry) => entry.action === 'POST /api/users') ||
      !auditLogs.body.logs.some((entry) => entry.action === 'POST /api/auth/login' && entry.statusCode === 200)
    ) {
      throw new Error('audit logs missing expected entries');
    }
    LOG(`audit logs ok (${auditLogs.body.total} records)`);

    // Agent hot update downloads the binary from master, verifies SHA256 and restarts.
    const updateResult = await fileApi('POST', `/api/nodes/${nodeId}/update`, {});
    if (updateResult.status !== 200 || updateResult.body.ok !== true) {
      throw new Error(`agent update failed: ${updateResult.status} ${JSON.stringify(updateResult.body)}`);
    }
    const oldAgent = agent;
    await waitFor(
      'agent exit after hot update',
      async () => oldAgent.exitCode !== null || oldAgent.signalCode !== null,
      10_000,
    );
    agent = startProcess(agentBinary, ['--config', agentConfigPath], {}, agentLogs, 'agent');
    await waitFor(
      'agent reconnect after hot update',
      async () => {
        const response = await requestJson(baseUrl, '/api/nodes', { token });
        return response.body?.nodes?.find((node) => node.id === nodeId)?.status === 'online';
      },
      15_000,
    );
    LOG(`agent hot update ok (${updateResult.body.previousVersion} -> ${updateResult.body.version})`);

    await stopProcess(agent);
    await waitFor('node offline', async () => {
      const response = await requestJson(baseUrl, '/api/nodes', { token });
      return response.body?.nodes?.find((node) => node.id === nodeId)?.status === 'offline';
    });
    agent = startProcess(agentBinary, ['--config', agentConfigPath], {}, agentLogs, 'agent');
    await waitFor('agent reconnect with persisted secret', async () => {
      const response = await requestJson(baseUrl, '/api/nodes', { token });
      return response.body?.nodes?.find((node) => node.id === nodeId)?.status === 'online';
    });
    LOG('offline detection + secret reconnect ok');

    await stopProcess(agent);
    await stopProcess(master);
    if (mockServer?.listening) await new Promise((resolve) => mockServer.close(resolve));
    LOG(`PASS (node ${nodeId})`);
  } catch (error) {
    console.error(`[e2e] FAILED: ${error.message}`);
    if (masterLogs.length) console.error(masterLogs.join('').split('\n').slice(-25).join('\n'));
    if (agentLogs.length) console.error(agentLogs.join('').split('\n').slice(-25).join('\n'));
    process.exitCode = 1;
  } finally {
    await stopProcess(agent);
    await stopProcess(master);
    if (mockServer?.listening) await new Promise((resolve) => mockServer.close(resolve));
    if (KEEP) console.log(`[e2e] workdir kept: ${workDir}`);
    else rmSync(workDir, { recursive: true, force: true });
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
