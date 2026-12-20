import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { TelemetryMetrics } from '@xekipanel/protocol';
import { io, type Socket } from 'socket.io-client';
import { createApp, type AppContext, type BuiltApp } from '../src/app.js';
import { loadMasterConfig, type MasterConfig } from '../src/config/index.js';

export interface TestHarness {
  built: BuiltApp;
  ctx: AppContext;
  config: MasterConfig;
  baseUrl: string;
  dir: string;
  sockets: Socket[];
  close(): Promise<void>;
}

export function makeConfig(dir: string, extra = ''): { config: MasterConfig; configPath: string } {
  const configDir = path.join(dir, 'config');
  const configPath = path.join(configDir, 'master.toml');
  mkdirSync(configDir, { recursive: true });
  const dbPath = path.join(dir, 'data', 'test.db');
  const body = `
[server]
host = "127.0.0.1"
port = 8080
public_url = ""
web_dir = "${path.join(dir, 'no-web').replace(/\\/g, '\\\\')}"
trust_proxy = false
cors_origins = []

[security]
jwt_secret = ""
token_ttl_hours = 12
login_rate_limit_max = 200
login_rate_limit_window_minutes = 5

[database]
driver = "sqlite"
path = "${dbPath.replace(/\\/g, '\\\\')}"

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
binary_dir = "${path.join(dir, 'no-bin').replace(/\\/g, '\\\\')}"

[log]
level = "silent"
${extra}
`;
  writeFileSync(configPath, body);
  return { config: loadMasterConfig(configPath).config, configPath };
}

export function makeTempDir(prefix = 'xekipanel-master-'): string {
  return mkdtempSync(path.join(tmpdir(), prefix));
}

export function sampleMetrics(overrides: Partial<TelemetryMetrics> = {}): TelemetryMetrics {
  return {
    cpuPercent: 23.5,
    load1: 0.42,
    load5: 0.35,
    load15: 0.3,
    memory: {
      totalBytes: 8 * 1024 ** 3,
      usedBytes: 3 * 1024 ** 3,
      availableBytes: 5 * 1024 ** 3,
      cachedBytes: 1024 ** 3,
      usagePercent: 37.5,
      swapTotalBytes: 1024 ** 3,
      swapUsedBytes: 64 * 1024 ** 2,
    },
    disk: {
      mount: '/',
      totalBytes: 100 * 1024 ** 3,
      usedBytes: 40 * 1024 ** 3,
      availableBytes: 60 * 1024 ** 3,
      usagePercent: 40,
      readBytesPerSec: 1024,
      writeBytesPerSec: 2048,
      readIops: 4,
      writeIops: 8,
    },
    network: {
      rxBytesPerSec: 1500,
      txBytesPerSec: 800,
      rxTotalBytes: 10 * 1024 ** 3,
      txTotalBytes: 2 * 1024 ** 3,
    },
    uptimeSeconds: 123_456,
    processCount: 142,
    ...overrides,
  };
}

export async function startHarness(extraConfig = ''): Promise<TestHarness> {
  const dir = makeTempDir();
  const { config } = makeConfig(dir, extraConfig);
  const built = await createApp(config);
  await built.app.listen({ port: 0, host: '127.0.0.1' });
  const address = built.app.server.address();
  if (!address || typeof address === 'string') throw new Error('server address unavailable');
  const baseUrl = `http://127.0.0.1:${address.port}`;
  const sockets: Socket[] = [];
  await built.ctx.authService.createAdmin('admin', 'AdminPass12345');

  return {
    built,
    ctx: built.ctx,
    config,
    baseUrl,
    dir,
    sockets,
    async close() {
      for (const socket of sockets) socket.disconnect();
      await built.app.close();
    },
  };
}

export function waitForEvent<T = unknown>(
  socket: Socket,
  event: string,
  predicate?: (payload: T) => boolean,
  timeoutMs = 5000,
): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      socket.off(event, handler);
      reject(new Error(`Timed out waiting for event ${event}`));
    }, timeoutMs);
    const handler = (payload: T) => {
      try {
        if (predicate && !predicate(payload)) return;
      } catch (error) {
        clearTimeout(timer);
        socket.off(event, handler);
        reject(error);
        return;
      }
      clearTimeout(timer);
      socket.off(event, handler);
      resolve(payload);
    };
    socket.on(event, handler);
  });
}

export function waitForConnect(socket: Socket, timeoutMs = 5000): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Timed out waiting for connect')), timeoutMs);
    socket.once('connect', () => {
      clearTimeout(timer);
      resolve();
    });
    socket.once('connect_error', (error: Error) => {
      clearTimeout(timer);
      reject(error);
    });
  });
}

export function waitForConnectError(socket: Socket, timeoutMs = 5000): Promise<Error> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Timed out waiting for connect_error')), timeoutMs);
    socket.once('connect_error', (error: Error) => {
      clearTimeout(timer);
      resolve(error);
    });
    socket.once('connect', () => {
      clearTimeout(timer);
      reject(new Error('Expected connection to fail'));
    });
  });
}

export interface AgentAck {
  ok: boolean;
  nodeId?: string;
  secret?: string;
  node?: { id: string; name: string; status: string; hostname: string };
  error?: { code: string; message: string };
}

export function emitAck<T = unknown>(socket: Socket, event: string, payload: unknown, timeoutMs = 5000): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`Timed out waiting for ack of ${event}`)), timeoutMs);
    socket.emit(event, payload, (response: T) => {
      clearTimeout(timer);
      resolve(response);
    });
  });
}

export function connectAgent(baseUrl: string, auth: Record<string, string>): Socket {
  return io(`${baseUrl}/agent`, {
    auth,
    transports: ['websocket'],
    reconnection: false,
    forceNew: true,
    timeout: 4000,
  });
}

export function connectClient(baseUrl: string, token: string): Socket {
  return io(`${baseUrl}/client`, {
    auth: { token },
    transports: ['websocket'],
    reconnection: false,
    forceNew: true,
    timeout: 4000,
  });
}

export async function apiJson<T = Record<string, unknown>>(
  baseUrl: string,
  pathname: string,
  options: { method?: string; token?: string; body?: unknown } = {},
): Promise<{ status: number; body: T }> {
  const headers: Record<string, string> = { Accept: 'application/json' };
  if (options.body !== undefined) headers['Content-Type'] = 'application/json';
  if (options.token) headers.Authorization = `Bearer ${options.token}`;
  const response = await fetch(`${baseUrl}${pathname}`, {
    method: options.method ?? 'GET',
    headers,
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
  });
  const text = await response.text();
  let body: unknown = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = text;
  }
  return { status: response.status, body: body as T };
}

export async function loginAsAdmin(baseUrl: string): Promise<string> {
  const response = await apiJson<{ token: string }>(baseUrl, '/api/auth/login', {
    method: 'POST',
    body: { username: 'admin', password: 'AdminPass12345' },
  });
  if (response.status !== 200) throw new Error(`login failed: ${JSON.stringify(response.body)}`);
  return response.body.token;
}
