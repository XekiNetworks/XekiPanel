import { describe, expect, it } from 'vitest';
import {
  AgentAuthSchema,
  CreateRegistrationTokenSchema,
  PtyInputSchema,
  RegisterAckSchema,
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
});
