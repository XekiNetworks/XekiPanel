import { describe, expect, it } from 'vitest';
import {
  AgentAuthSchema,
  CreateRegistrationTokenSchema,
  CustomServiceDefinitionSchema,
  PtyInputSchema,
  RegisterAckSchema,
  ServiceRunlevelsRequestSchema,
  ServicesOverviewSchema,
  TelemetryMetricsSchema,
} from '../src/index.js';

const validMetrics = {
  cpuPercent: 31.5,
  load1: 0.42,
  load5: 0.3,
  load15: 0.25,
  memory: {
    totalBytes: 1024,
    usedBytes: 512,
    availableBytes: 512,
    cachedBytes: 128,
    usagePercent: 50,
    swapTotalBytes: 0,
    swapUsedBytes: 0,
  },
  disk: {
    mount: '/',
    totalBytes: 2048,
    usedBytes: 1024,
    availableBytes: 1024,
    usagePercent: 50,
    readBytesPerSec: 10,
    writeBytesPerSec: 20,
    readIops: 1,
    writeIops: 2,
  },
  network: { rxBytesPerSec: 100, txBytesPerSec: 50, rxTotalBytes: 1000, txTotalBytes: 500 },
  uptimeSeconds: 1234,
  processCount: 42,
};

describe('protocol schemas', () => {
  it('validates telemetry metrics and rejects impossible values', () => {
    expect(TelemetryMetricsSchema.parse(validMetrics).cpuPercent).toBe(31.5);
    expect(TelemetryMetricsSchema.safeParse({ ...validMetrics, cpuPercent: 101 }).success).toBe(false);
    expect(TelemetryMetricsSchema.safeParse({ ...validMetrics, cpuPercent: -1 }).success).toBe(false);
    expect(
      TelemetryMetricsSchema.safeParse({
        ...validMetrics,
        memory: { ...validMetrics.memory, usedBytes: -5 },
      }).success,
    ).toBe(false);
    expect(TelemetryMetricsSchema.safeParse({ ...validMetrics, processCount: 1.5 }).success).toBe(false);
  });

  it('accepts either registration token or node credentials in the agent handshake', () => {
    expect(AgentAuthSchema.safeParse({ registrationToken: 'a'.repeat(32) }).success).toBe(true);
    expect(AgentAuthSchema.safeParse({ nodeId: 'node-1', secret: 'b'.repeat(32) }).success).toBe(true);
    expect(AgentAuthSchema.safeParse({ nodeId: 'node-1' }).success).toBe(false);
    expect(AgentAuthSchema.safeParse({ registrationToken: 'short' }).success).toBe(false);
  });

  it('validates discriminated ack responses', () => {
    expect(RegisterAckSchema.safeParse({ ok: false, error: { code: 'x', message: 'y' } }).success).toBe(true);
    expect(RegisterAckSchema.safeParse({ ok: true, nodeId: 'id', secret: 'secret' }).success).toBe(false);
  });

  it('enforces PTY session identifiers and base64 payload limits', () => {
    expect(PtyInputSchema.safeParse({ sessionId: 'session_1234', data: Buffer.from('ls\r').toString('base64') }).success).toBe(true);
    expect(PtyInputSchema.safeParse({ sessionId: '../escape', data: 'YQ==' }).success).toBe(false);
    expect(PtyInputSchema.safeParse({ sessionId: 'session_1234', data: '***' }).success).toBe(false);
    expect(PtyInputSchema.safeParse({ sessionId: 'session_1234', data: 'A'.repeat(90_001) }).success).toBe(false);
  });

  it('applies defaults when creating a registration token', () => {
    const parsed = CreateRegistrationTokenSchema.parse({});
    expect(parsed).toEqual({ name: '', group: '', region: '', tags: [] });
  });

  it('validates service overviews and runlevel requests', () => {
    const overview = {
      backend: 'openrc',
      available: true,
      reason: '',
      superviseDaemon: true,
      services: [
        {
          name: 'xekipanel-worker',
          description: 'worker',
          status: 'started',
          source: 'custom',
          runlevels: ['default'],
          customName: 'worker',
        },
      ],
      total: 1,
    };
    expect(ServicesOverviewSchema.safeParse(overview).success).toBe(true);
    expect(ServicesOverviewSchema.safeParse({ ...overview, backend: 'systemd' }).success).toBe(false);
    expect(ServiceRunlevelsRequestSchema.safeParse({ name: 'nginx', runlevels: ['boot', 'default'] }).success).toBe(true);
    expect(ServiceRunlevelsRequestSchema.safeParse({ name: 'nginx', runlevels: ['sysinit'] }).success).toBe(false);
    expect(ServiceRunlevelsRequestSchema.safeParse({ name: '../etc/passwd', runlevels: [] }).success).toBe(false);
  });

  it('validates custom service definitions', () => {
    const definition = {
      name: 'worker-1',
      description: 'demo',
      command: '/usr/bin/demo',
      args: ['--port', '8080'],
      workingDirectory: '/srv/demo',
      user: 'root',
      environment: { APP_ENV: 'prod' },
      autoRestart: true,
      restartDelaySeconds: 3,
    };
    expect(CustomServiceDefinitionSchema.safeParse(definition).success).toBe(true);
    expect(CustomServiceDefinitionSchema.safeParse({ ...definition, name: 'Worker' }).success).toBe(false);
    expect(CustomServiceDefinitionSchema.safeParse({ ...definition, name: 'worker-' }).success).toBe(false);
    expect(CustomServiceDefinitionSchema.safeParse({ ...definition, command: 'demo' }).success).toBe(false);
    expect(CustomServiceDefinitionSchema.safeParse({ ...definition, workingDirectory: 'relative' }).success).toBe(false);
    expect(CustomServiceDefinitionSchema.safeParse({ ...definition, restartDelaySeconds: 3600 }).success).toBe(false);
    expect(CustomServiceDefinitionSchema.safeParse({ ...definition, environment: { 'BAD-KEY': 'x' } }).success).toBe(false);
  });
});
