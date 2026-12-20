import type { TelemetryMetrics, TelemetryPoint } from '@xekipanel/protocol';
import type { Database } from '../database.js';

interface RawSampleRow {
  ts: number;
  cpu_percent: number;
  memory_percent: number;
  memory_used_bytes: number;
  disk_percent: number;
  disk_read_bps: number;
  disk_write_bps: number;
  net_rx_bps: number;
  net_tx_bps: number;
  load1: number;
  load5: number;
  load15: number;
}

const POINT_COLUMNS = `ts, cpu_percent, memory_percent, memory_used_bytes, disk_percent,
  disk_read_bps, disk_write_bps, net_rx_bps, net_tx_bps, load1, load5, load15`;

function toPoint(row: RawSampleRow): TelemetryPoint {
  return {
    ts: Number(row.ts),
    cpuPercent: Number(row.cpu_percent),
    memoryPercent: Number(row.memory_percent),
    memoryUsedBytes: Number(row.memory_used_bytes),
    diskPercent: Number(row.disk_percent),
    diskReadBytesPerSec: Number(row.disk_read_bps),
    diskWriteBytesPerSec: Number(row.disk_write_bps),
    netRxBytesPerSec: Number(row.net_rx_bps),
    netTxBytesPerSec: Number(row.net_tx_bps),
    load1: Number(row.load1),
    load5: Number(row.load5),
    load15: Number(row.load15),
  };
}

export class TelemetryRepository {
  constructor(private readonly db: Database) {}

  insertSample(nodeId: string, ts: number, metrics: TelemetryMetrics): void {
    this.db.run(
      `INSERT INTO telemetry_samples
        (node_id, ts, cpu_percent, memory_percent, memory_used_bytes, disk_percent,
         disk_read_bps, disk_write_bps, net_rx_bps, net_tx_bps, load1, load5, load15)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(node_id, ts) DO NOTHING`,
      [
        nodeId,
        ts,
        metrics.cpuPercent,
        metrics.memory.usagePercent,
        metrics.memory.usedBytes,
        metrics.disk.usagePercent,
        metrics.disk.readBytesPerSec,
        metrics.disk.writeBytesPerSec,
        metrics.network.rxBytesPerSec,
        metrics.network.txBytesPerSec,
        metrics.load1,
        metrics.load5,
        metrics.load15,
      ],
    );
  }

  listRaw(nodeId: string, from: number, to: number): TelemetryPoint[] {
    const rows = this.db.all<RawSampleRow>(
      `SELECT ${POINT_COLUMNS} FROM telemetry_samples
       WHERE node_id = ? AND ts >= ? AND ts <= ? ORDER BY ts ASC`,
      [nodeId, from, to],
    );
    return rows.map(toPoint);
  }

  listRollups(nodeId: string, from: number, to: number): TelemetryPoint[] {
    const rows = this.db.all<RawSampleRow>(
      `SELECT bucket_ts AS ts, cpu_percent, memory_percent, memory_used_bytes, disk_percent,
              disk_read_bps, disk_write_bps, net_rx_bps, net_tx_bps, load1, load5, load15
       FROM telemetry_rollups
       WHERE node_id = ? AND bucket_ts >= ? AND bucket_ts <= ? ORDER BY bucket_ts ASC`,
      [nodeId, from, to],
    );
    return rows.map(toPoint);
  }

  aggregateIntoRollups(cutoffTs: number, bucketMs: number): number {
    const bucketExpr = 'CAST(ts / ? AS INTEGER) * ?';
    return this.db.transaction(() => {
      this.db.run(
        `INSERT INTO telemetry_rollups
          (node_id, bucket_ts, sample_count, cpu_percent, memory_percent, memory_used_bytes, disk_percent,
           disk_read_bps, disk_write_bps, net_rx_bps, net_tx_bps, load1, load5, load15)
         SELECT node_id, ${bucketExpr} AS bucket_ts, COUNT(*),
                AVG(cpu_percent), AVG(memory_percent), AVG(memory_used_bytes), AVG(disk_percent),
                AVG(disk_read_bps), AVG(disk_write_bps), AVG(net_rx_bps), AVG(net_tx_bps),
                AVG(load1), AVG(load5), AVG(load15)
         FROM telemetry_samples
         WHERE ts < ?
         GROUP BY node_id, ${bucketExpr}
         ON CONFLICT(node_id, bucket_ts) DO UPDATE SET
           sample_count = excluded.sample_count,
           cpu_percent = excluded.cpu_percent,
           memory_percent = excluded.memory_percent,
           memory_used_bytes = excluded.memory_used_bytes,
           disk_percent = excluded.disk_percent,
           disk_read_bps = excluded.disk_read_bps,
           disk_write_bps = excluded.disk_write_bps,
           net_rx_bps = excluded.net_rx_bps,
           net_tx_bps = excluded.net_tx_bps,
           load1 = excluded.load1,
           load5 = excluded.load5,
           load15 = excluded.load15`,
        [bucketMs, bucketMs, cutoffTs, bucketMs, bucketMs],
      );
      const removed = this.db.run('DELETE FROM telemetry_samples WHERE ts < ?', [cutoffTs]);
      return removed.changes;
    });
  }

  purgeRollups(before: number): number {
    return this.db.run('DELETE FROM telemetry_rollups WHERE bucket_ts < ?', [before]).changes;
  }
}
