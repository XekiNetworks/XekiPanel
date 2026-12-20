import { describe, expect, it, vi } from 'vitest';
import type { TelemetryPoint } from '@xekipanel/protocol';
import { SqliteDatabase } from '../src/db/database.js';
import { migrate } from '../src/db/migrate.js';
import { NodeRepository } from '../src/db/repositories/nodes.js';
import { TelemetryRepository } from '../src/db/repositories/telemetry.js';
import { RealtimeBus } from '../src/realtime/bus.js';
import { TelemetryService, downsamplePoints } from '../src/services/telemetry-service.js';
import { sampleMetrics } from './helpers.js';

function setupService() {
  const db = new SqliteDatabase(':memory:');
  migrate(db);
  const nodeRepo = new NodeRepository(db);
  const telemetryRepo = new TelemetryRepository(db);
  const bus = new RealtimeBus();
  nodeRepo.insert({
    id: 'node-1',
    name: 'node-1',
    hostname: 'node-1.local',
    groupName: '',
    region: '',
    tags: [],
    secretHash: 'a'.repeat(64),
    systemInfo: {
      hostname: 'node-1.local',
      os: 'Linux',
      kernel: '6.0',
      arch: 'amd64',
      cpuModel: 'Test CPU',
      cpuCores: 2,
      totalMemoryBytes: 1024,
      totalDiskBytes: 1024,
    },
    agentVersion: 'test',
    now: 1000,
  });
  const service = new TelemetryService(telemetryRepo, bus, {
    persistIntervalMs: 500,
    rawHotWindowMinutes: 15,
    rollupBucketMinutes: 5,
    rollupRetentionDays: 30,
    maxHistoryPoints: 240,
  });
  return { db, telemetryRepo, bus, service };
}

describe('TelemetryService', () => {
  it('broadcasts realtime updates and persists throttled samples', () => {
    const { service, bus } = setupService();
    const received: number[] = [];
    bus.on('telemetry', (update) => received.push(update.metrics.cpuPercent));

    const now = Date.now();
    service.ingest('node-1', sampleMetrics({ cpuPercent: 10 }), now);
    service.ingest('node-1', sampleMetrics({ cpuPercent: 20 }), now + 100);
    const latest = service.ingest('node-1', sampleMetrics({ cpuPercent: 30 }), now + 700);

    expect(received).toEqual([10, 20, 30]);
    expect(latest.receivedAt).toBe(now + 700);
    expect(service.latestFor('node-1')?.metrics.cpuPercent).toBe(30);
    const raw = service.history('node-1', '15m', now + 700).points;
    expect(raw).toHaveLength(2);
    expect(raw.map((point) => point.cpuPercent)).toEqual([10, 30]);
  });

  it('rolls old raw samples up, keeps hot samples raw, downsamples and purges expired rollups', () => {
    const { service, telemetryRepo } = setupService();
    const now = Date.now();
    const base = now - 2 * 60 * 60_000;

    for (let index = 0; index < 8; index += 1) {
      service.ingest('node-1', sampleMetrics({ cpuPercent: 10 * (index + 1) }), base + index * 1000);
    }

    const first = service.runMaintenance(now);
    expect(first.removedRawSamples).toBe(8);
    expect(first.purgedRollups).toBe(0);

    const rolled = service.history('node-1', '24h', now);
    expect(rolled.points).toHaveLength(1);
    expect(rolled.points[0]?.cpuPercent).toBeCloseTo(45, 6);

    service.ingest('node-1', sampleMetrics({ cpuPercent: 50 }), now - 3000);
    service.ingest('node-1', sampleMetrics({ cpuPercent: 60 }), now - 2000);
    service.ingest('node-1', sampleMetrics({ cpuPercent: 70 }), now - 1000);
    const hot = service.history('node-1', '15m', now);
    expect(hot.points.map((point) => point.cpuPercent)).toEqual([50, 60, 70]);

    const mixed = service.history('node-1', '24h', now);
    expect(mixed.points).toHaveLength(4);
    expect(mixed.points[0]?.cpuPercent).toBeCloseTo(45, 6);

    const later = now + 31 * 24 * 60 * 60_000;
    const second = service.runMaintenance(later);
    expect(second.purgedRollups).toBeGreaterThanOrEqual(1);
    expect(telemetryRepo.listRollups('node-1', 0, later + 86_400_000)).toHaveLength(0);
    expect(telemetryRepo.listRaw('node-1', 0, later + 86_400_000)).toHaveLength(0);
  });

  it('removes runtime state for deleted nodes and handles maintenance timers', () => {
    vi.useFakeTimers();
    try {
      const { service } = setupService();
      const errors: unknown[] = [];
      service.ingest('node-1', sampleMetrics(), Date.now());
      expect(service.latestFor('node-1')).not.toBeNull();
      service.startMaintenance(60_000, (error) => errors.push(error));
      vi.advanceTimersByTime(120_000);
      expect(errors).toHaveLength(0);
      service.stop();
      service.removeNode('node-1');
      expect(service.latestFor('node-1')).toBeNull();
      expect(service.latestRecord()).toEqual({});
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('downsamplePoints', () => {
  it('averages points into time buckets without exceeding the limit', () => {
    const base = 1_000_000;
    const points: TelemetryPoint[] = Array.from({ length: 10 }, (_, index) => ({
      ts: base + index,
      cpuPercent: index,
      memoryPercent: index,
      memoryUsedBytes: index,
      diskPercent: index,
      diskReadBytesPerSec: index,
      diskWriteBytesPerSec: index,
      netRxBytesPerSec: index,
      netTxBytesPerSec: index,
      load1: index,
      load5: index,
      load15: index,
    }));
    const result = downsamplePoints(points, 3, base, base + 9);
    expect(result).toHaveLength(3);
    expect(result[0]?.cpuPercent).toBeCloseTo(1, 6);
    expect(result[1]?.cpuPercent).toBeCloseTo(4, 6);
    expect(result[2]?.cpuPercent).toBeCloseTo(7.5, 6);
    expect(result[2]?.ts).toBe(base + 8);
    expect(downsamplePoints(points.slice(0, 2), 3, base, base + 9)).toHaveLength(2);
  });
});
