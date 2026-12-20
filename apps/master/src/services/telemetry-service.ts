import type {
  TelemetryHistoryRange,
  TelemetryMetrics,
  TelemetryPoint,
  TelemetryUpdate,
} from '@xekipanel/protocol';
import type { TelemetryRepository } from '../db/repositories/telemetry.js';
import type { RealtimeBus } from '../realtime/bus.js';

const RANGE_MS: Record<TelemetryHistoryRange, number> = {
  '15m': 15 * 60_000,
  '1h': 60 * 60_000,
  '6h': 6 * 60 * 60_000,
  '24h': 24 * 60 * 60_000,
  '7d': 7 * 24 * 60 * 60_000,
};

export interface TelemetryServiceOptions {
  persistIntervalMs: number;
  rawHotWindowMinutes: number;
  rollupBucketMinutes: number;
  rollupRetentionDays: number;
  maxHistoryPoints: number;
}

function averagePoints(points: TelemetryPoint[]): TelemetryPoint {
  const sum = {
    ts: 0,
    cpuPercent: 0,
    memoryPercent: 0,
    memoryUsedBytes: 0,
    diskPercent: 0,
    diskReadBytesPerSec: 0,
    diskWriteBytesPerSec: 0,
    netRxBytesPerSec: 0,
    netTxBytesPerSec: 0,
    load1: 0,
    load5: 0,
    load15: 0,
  };
  for (const point of points) {
    sum.ts += point.ts;
    sum.cpuPercent += point.cpuPercent;
    sum.memoryPercent += point.memoryPercent;
    sum.memoryUsedBytes += point.memoryUsedBytes;
    sum.diskPercent += point.diskPercent;
    sum.diskReadBytesPerSec += point.diskReadBytesPerSec;
    sum.diskWriteBytesPerSec += point.diskWriteBytesPerSec;
    sum.netRxBytesPerSec += point.netRxBytesPerSec;
    sum.netTxBytesPerSec += point.netTxBytesPerSec;
    sum.load1 += point.load1;
    sum.load5 += point.load5;
    sum.load15 += point.load15;
  }
  const n = points.length;
  return {
    ts: Math.round(sum.ts / n),
    cpuPercent: sum.cpuPercent / n,
    memoryPercent: sum.memoryPercent / n,
    memoryUsedBytes: sum.memoryUsedBytes / n,
    diskPercent: sum.diskPercent / n,
    diskReadBytesPerSec: sum.diskReadBytesPerSec / n,
    diskWriteBytesPerSec: sum.diskWriteBytesPerSec / n,
    netRxBytesPerSec: sum.netRxBytesPerSec / n,
    netTxBytesPerSec: sum.netTxBytesPerSec / n,
    load1: sum.load1 / n,
    load5: sum.load5 / n,
    load15: sum.load15 / n,
  };
}

export function downsamplePoints(
  points: TelemetryPoint[],
  maxPoints: number,
  from: number,
  to: number,
): TelemetryPoint[] {
  if (points.length <= maxPoints) return points;
  const buckets: TelemetryPoint[][] = Array.from({ length: maxPoints }, () => []);
  const span = Math.max(1, to - from);
  for (const point of points) {
    const index = Math.min(maxPoints - 1, Math.max(0, Math.floor(((point.ts - from) / span) * maxPoints)));
    buckets[index]?.push(point);
  }
  return buckets.filter((bucket) => bucket.length > 0).map(averagePoints);
}

export class TelemetryService {
  private readonly latest = new Map<string, TelemetryUpdate>();
  private readonly lastPersistedAt = new Map<string, number>();
  private timer?: NodeJS.Timeout;

  constructor(
    private readonly repo: TelemetryRepository,
    private readonly bus: RealtimeBus,
    private readonly options: TelemetryServiceOptions,
  ) {}

  ingest(nodeId: string, metrics: TelemetryMetrics, now = Date.now()): TelemetryUpdate {
    const update: TelemetryUpdate = { nodeId, metrics, receivedAt: now };
    this.latest.set(nodeId, update);
    this.bus.emit('telemetry', update);

    const last = this.lastPersistedAt.get(nodeId) ?? 0;
    if (now - last >= this.options.persistIntervalMs) {
      this.repo.insertSample(nodeId, now, metrics);
      this.lastPersistedAt.set(nodeId, now);
    }
    return update;
  }

  latestFor(nodeId: string): TelemetryUpdate | null {
    return this.latest.get(nodeId) ?? null;
  }

  latestRecord(): Record<string, TelemetryUpdate> {
    return Object.fromEntries(this.latest.entries());
  }

  removeNode(nodeId: string): void {
    this.latest.delete(nodeId);
    this.lastPersistedAt.delete(nodeId);
  }

  history(nodeId: string, range: TelemetryHistoryRange, now = Date.now()): {
    range: TelemetryHistoryRange;
    from: number;
    to: number;
    points: TelemetryPoint[];
  } {
    const span = RANGE_MS[range];
    const from = now - span;
    const to = now;
    const hotWindowMs = this.options.rawHotWindowMinutes * 60_000;
    const bucketMs = this.options.rollupBucketMinutes * 60_000;
    const rawBoundary = Math.floor((now - hotWindowMs) / bucketMs) * bucketMs;

    const rollups = from < rawBoundary ? this.repo.listRollups(nodeId, from, rawBoundary - 1) : [];
    const raw = this.repo.listRaw(nodeId, Math.max(from, rawBoundary), to);
    const points = downsamplePoints([...rollups, ...raw], this.options.maxHistoryPoints, from, to);
    return { range, from, to, points };
  }

  runMaintenance(now = Date.now()): { removedRawSamples: number; purgedRollups: number } {
    const hotWindowMs = this.options.rawHotWindowMinutes * 60_000;
    const bucketMs = this.options.rollupBucketMinutes * 60_000;
    const hotBoundary = Math.floor((now - hotWindowMs) / bucketMs) * bucketMs;
    const removedRawSamples = this.repo.aggregateIntoRollups(hotBoundary, bucketMs);
    const retentionCutoff = now - this.options.rollupRetentionDays * 24 * 60 * 60_000;
    const purgedRollups = this.repo.purgeRollups(retentionCutoff);
    return { removedRawSamples, purgedRollups };
  }

  startMaintenance(intervalMs: number, onError: (error: unknown) => void): void {
    if (this.timer) return;
    const tick = () => {
      try {
        this.runMaintenance();
      } catch (error) {
        onError(error);
      }
    };
    tick();
    this.timer = setInterval(tick, intervalMs);
    this.timer.unref();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
  }
}
