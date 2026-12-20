import type { TelemetryHistoryRange, TelemetryPoint } from '@xekipanel/protocol';
import { formatBytes, formatLoad, formatPercent, formatSpeed } from './format';

const MONO_FONT = '"JetBrains Mono Variable", "JetBrains Mono", ui-monospace, monospace';

export interface ChartTheme {
  dark: boolean;
  text: string;
  muted: string;
  grid: string;
  accent: string;
  neutral: string;
  warm: string;
  tooltipBg: string;
  tooltipBorder: string;
}

function cssVar(styles: CSSStyleDeclaration, name: string, fallback: string): string {
  const value = styles.getPropertyValue(name).trim();
  return value || fallback;
}

export function readChartTheme(): ChartTheme {
  const styles = getComputedStyle(document.documentElement);
  const dark = document.documentElement.classList.contains('dark');
  return {
    dark,
    text: cssVar(styles, '--app-text-2', dark ? '#9ea7a1' : '#525a54'),
    muted: cssVar(styles, '--app-text-3', dark ? '#707b74' : '#7c857e'),
    grid: cssVar(styles, '--app-line', dark ? '#252c28' : '#dcdfd9'),
    accent: cssVar(styles, '--app-accent', dark ? '#4fae8a' : '#1f7a5c'),
    neutral: dark ? '#8d9a93' : '#7f8a84',
    warm: cssVar(styles, '--app-warn', dark ? '#cfa45c' : '#9a6a1f'),
    tooltipBg: cssVar(styles, '--app-panel-2', dark ? '#1c211e' : '#eff0ec'),
    tooltipBorder: cssVar(styles, '--app-line-strong', dark ? '#35403a' : '#c6cbc3'),
  };
}

function axisTimeFormatter(range: TelemetryHistoryRange): (value: number) => string {
  return (value: number) => {
    const date = new Date(value);
    const hh = String(date.getHours()).padStart(2, '0');
    const mm = String(date.getMinutes()).padStart(2, '0');
    if (range === '7d') {
      return `${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
    }
    if (range === '24h') {
      return `${hh}:${mm}`;
    }
    return `${hh}:${mm}`;
  };
}

interface SeriesSpec {
  name: string;
  color: string;
  pick: (point: TelemetryPoint) => number;
  area?: boolean;
}

interface LineOptionInput {
  points: TelemetryPoint[];
  range: TelemetryHistoryRange;
  theme: ChartTheme;
  series: SeriesSpec[];
  formatValue: (value: number) => string;
  yMax?: number;
  yLabel?: (value: number) => string;
}

function buildLineOption(input: LineOptionInput) {
  const { points, range, theme, series, formatValue, yMax, yLabel } = input;
  return {
    animationDuration: 180,
    animationDurationUpdate: 180,
    animationEasing: 'cubicOut',
    grid: { left: 6, right: 10, top: 12, bottom: 2, containLabel: true },
    tooltip: {
      trigger: 'axis',
      confine: true,
      backgroundColor: theme.tooltipBg,
      borderColor: theme.tooltipBorder,
      borderWidth: 1,
      padding: [6, 9],
      textStyle: { color: theme.text, fontSize: 11, fontFamily: MONO_FONT },
      axisPointer: { type: 'line', lineStyle: { color: theme.grid, width: 1, type: 'dashed' } },
      valueFormatter: (value: unknown) => formatValue(Number(value)),
    },
    xAxis: {
      type: 'time',
      boundaryGap: false,
      axisLine: { lineStyle: { color: theme.grid } },
      axisTick: { show: false },
      axisLabel: {
        color: theme.muted,
        fontSize: 10,
        fontFamily: MONO_FONT,
        hideOverlap: true,
        formatter: axisTimeFormatter(range),
      },
      splitLine: { show: false },
    },
    yAxis: {
      type: 'value',
      min: 0,
      max: yMax,
      interval: yMax === 100 ? 25 : undefined,
      splitNumber: 3,
      axisLine: { show: false },
      axisTick: { show: false },
      axisLabel: {
        color: theme.muted,
        fontSize: 10,
        fontFamily: MONO_FONT,
        formatter: (value: number) => (yLabel ? yLabel(value) : formatValue(value)),
      },
      splitLine: { lineStyle: { color: theme.grid, width: 1 } },
    },
    series: series.map((spec) => ({
      name: spec.name,
      type: 'line',
      showSymbol: false,
      smooth: 0.15,
      sampling: 'lttb',
      lineStyle: { width: 1.6, color: spec.color },
      itemStyle: { color: spec.color },
      areaStyle: spec.area ? { color: spec.color, opacity: theme.dark ? 0.1 : 0.07 } : undefined,
      emphasis: { disabled: true },
      data: points.map((point) => [point.ts, spec.pick(point)]),
    })),
  };
}

export function cpuMemoryOption(points: TelemetryPoint[], range: TelemetryHistoryRange, theme: ChartTheme) {
  return buildLineOption({
    points,
    range,
    theme,
    yMax: 100,
    formatValue: (value) => formatPercent(value),
    yLabel: (value) => `${Math.round(value)}%`,
    series: [
      { name: 'CPU', color: theme.accent, pick: (p) => p.cpuPercent, area: true },
      { name: '内存', color: theme.neutral, pick: (p) => p.memoryPercent },
    ],
  });
}

export function networkOption(points: TelemetryPoint[], range: TelemetryHistoryRange, theme: ChartTheme) {
  return buildLineOption({
    points,
    range,
    theme,
    formatValue: (value) => formatSpeed(value),
    yLabel: (value) => formatBytes(value, 0),
    series: [
      { name: '下行', color: theme.accent, pick: (p) => p.netRxBytesPerSec, area: true },
      { name: '上行', color: theme.warm, pick: (p) => p.netTxBytesPerSec },
    ],
  });
}

export function diskIoOption(points: TelemetryPoint[], range: TelemetryHistoryRange, theme: ChartTheme) {
  return buildLineOption({
    points,
    range,
    theme,
    formatValue: (value) => formatSpeed(value),
    yLabel: (value) => formatBytes(value, 0),
    series: [
      { name: '读取', color: theme.accent, pick: (p) => p.diskReadBytesPerSec, area: true },
      { name: '写入', color: theme.warm, pick: (p) => p.diskWriteBytesPerSec },
    ],
  });
}

export function loadOption(points: TelemetryPoint[], range: TelemetryHistoryRange, theme: ChartTheme) {
  return buildLineOption({
    points,
    range,
    theme,
    formatValue: (value) => formatLoad(value),
    yLabel: (value) => value.toFixed(1),
    series: [
      { name: '1m', color: theme.accent, pick: (p) => p.load1, area: true },
      { name: '5m', color: theme.neutral, pick: (p) => p.load5 },
      { name: '15m', color: theme.warm, pick: (p) => p.load15 },
    ],
  });
}
