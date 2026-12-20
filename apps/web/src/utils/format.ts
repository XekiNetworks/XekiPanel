import type { TelemetryMetrics, TelemetryPoint, TelemetryUpdate } from '@xekipanel/protocol';

const BYTE_UNITS = ['B', 'KB', 'MB', 'GB', 'TB', 'PB'];

export function formatBytes(value: number, fractionDigits?: number): string {
  if (!Number.isFinite(value) || value <= 0) return '0 B';
  let index = 0;
  let scaled = value;
  while (scaled >= 1024 && index < BYTE_UNITS.length - 1) {
    scaled /= 1024;
    index += 1;
  }
  const digits = fractionDigits ?? (index === 0 ? 0 : scaled >= 100 ? 0 : scaled >= 10 ? 1 : 2);
  return `${scaled.toFixed(digits)} ${BYTE_UNITS[index]}`;
}

export function formatSpeed(bytesPerSecond: number): string {
  return `${formatBytes(bytesPerSecond)}/s`;
}

export function formatPercent(value: number | null | undefined, digits = 1): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '--';
  return `${value.toFixed(digits)}%`;
}

export function formatLoad(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '--';
  return value.toFixed(2);
}

export function formatUptime(seconds: number | null | undefined): string {
  if (seconds === null || seconds === undefined || !Number.isFinite(seconds) || seconds < 0) return '--';
  const total = Math.floor(seconds);
  const days = Math.floor(total / 86_400);
  const hours = Math.floor((total % 86_400) / 3_600);
  const minutes = Math.floor((total % 3_600) / 60);
  if (days > 0) return `${days}d ${hours}h`;
  if (hours > 0) return `${hours}h ${minutes}m`;
  if (minutes > 0) return `${minutes}m`;
  return `${total}s`;
}

const pad = (value: number) => String(value).padStart(2, '0');

export function formatClock(ts: number | null | undefined, withSeconds = true): string {
  if (!ts) return '--';
  const date = new Date(ts);
  const base = `${pad(date.getHours())}:${pad(date.getMinutes())}`;
  return withSeconds ? `${base}:${pad(date.getSeconds())}` : base;
}

export function formatDateTime(ts: number | null | undefined): string {
  if (!ts) return '--';
  const date = new Date(ts);
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

export function formatRelative(ts: number | null | undefined, now = Date.now()): string {
  if (!ts) return '--';
  const diff = Math.max(0, Math.floor((now - ts) / 1000));
  if (diff < 60) return '刚刚';
  if (diff < 3600) return `${Math.floor(diff / 60)} 分钟前`;
  if (diff < 86_400) return `${Math.floor(diff / 3600)} 小时前`;
  return `${Math.floor(diff / 86_400)} 天前`;
}

export function telemetryToPoint(update: TelemetryUpdate): TelemetryPoint {
  const m = update.metrics;
  return {
    ts: update.receivedAt,
    cpuPercent: m.cpuPercent,
    memoryPercent: m.memory.usagePercent,
    memoryUsedBytes: m.memory.usedBytes,
    diskPercent: m.disk.usagePercent,
    diskReadBytesPerSec: m.disk.readBytesPerSec,
    diskWriteBytesPerSec: m.disk.writeBytesPerSec,
    netRxBytesPerSec: m.network.rxBytesPerSec,
    netTxBytesPerSec: m.network.txBytesPerSec,
    load1: m.load1,
    load5: m.load5,
    load15: m.load15,
  };
}

export function telemetryPointFromMetrics(ts: number, m: TelemetryMetrics): TelemetryPoint {
  return {
    ts,
    cpuPercent: m.cpuPercent,
    memoryPercent: m.memory.usagePercent,
    memoryUsedBytes: m.memory.usedBytes,
    diskPercent: m.disk.usagePercent,
    diskReadBytesPerSec: m.disk.readBytesPerSec,
    diskWriteBytesPerSec: m.disk.writeBytesPerSec,
    netRxBytesPerSec: m.network.rxBytesPerSec,
    netTxBytesPerSec: m.network.txBytesPerSec,
    load1: m.load1,
    load5: m.load5,
    load15: m.load15,
  };
}
