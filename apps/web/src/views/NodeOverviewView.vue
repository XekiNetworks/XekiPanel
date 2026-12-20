<script setup lang="ts">
import type {
  PortInfo,
  ProcessInfo,
  TelemetryHistoryRange,
  TelemetryPoint,
} from '@xekipanel/protocol';
import { useDebounceFn, useIntervalFn } from '@vueuse/core';
import { computed, onMounted, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { api } from '@/api';
import EChart from '@/components/EChart.vue';
import MetricBar from '@/components/MetricBar.vue';
import { useTheme } from '@/composables/useTheme';
import { useNodesStore } from '@/stores/nodes';
import {
  cpuMemoryOption,
  diskIoOption,
  loadOption,
  networkOption,
  readChartTheme,
} from '@/utils/charts';
import {
  formatBytes,
  formatDateTime,
  formatLoad,
  formatPercent,
  formatSpeed,
  formatUptime,
  telemetryPointFromMetrics,
} from '@/utils/format';

const RANGE_OPTIONS: Array<{ value: TelemetryHistoryRange; label: string }> = [
  { value: '15m', label: '15 分钟' },
  { value: '1h', label: '1 小时' },
  { value: '6h', label: '6 小时' },
  { value: '24h', label: '24 小时' },
  { value: '7d', label: '7 天' },
];

const route = useRoute();
const router = useRouter();
const nodesStore = useNodesStore();
const { isDark } = useTheme();

const nodeId = computed(() => String(route.params.nodeId ?? ''));
const node = computed(() => nodesStore.nodeById(nodeId.value));
const online = computed(() => node.value?.status === 'online');
const latest = computed(() => nodesStore.latest[nodeId.value]);
const metrics = computed(() => latest.value?.metrics ?? null);

const refreshing = ref(false);
const range = ref<TelemetryHistoryRange>('1h');
const history = ref<{ points: TelemetryPoint[]; from: number; to: number } | null>(null);
const historyLoading = ref(false);
const historyError = ref('');
let historySeq = 0;

const processes = ref<ProcessInfo[]>([]);
const processTotal = ref(0);
const processQuery = ref('');
const processesLoading = ref(false);
const processesError = ref('');
let processSeq = 0;

const ports = ref<PortInfo[]>([]);
const portsTotal = ref(0);
const portsLoading = ref(false);
const portsError = ref('');
let portSeq = 0;

const killTarget = ref<ProcessInfo | null>(null);
const killing = ref(false);
const killError = ref('');
const removeOpen = ref(false);
const removing = ref(false);
const removeError = ref('');

const killOpen = computed({
  get: () => killTarget.value !== null,
  set: (open: boolean) => {
    if (!open) killTarget.value = null;
  },
});

const nodeMenuItems = computed(() => [
  [
    {
      label: '移除节点',
      icon: 'i-lucide-trash-2',
      onSelect: () => {
        removeError.value = '';
        removeOpen.value = true;
      },
    },
  ],
]);

async function loadHistory(silent = false) {
  const currentId = nodeId.value;
  if (!currentId) return;
  const seq = ++historySeq;
  if (!silent) historyLoading.value = true;
  historyError.value = '';
  try {
    const response = await api.getTelemetryHistory(currentId, range.value);
    if (seq !== historySeq || currentId !== nodeId.value) return;
    history.value = { points: response.points, from: response.from, to: response.to };
  } catch (error) {
    if (seq === historySeq) {
      historyError.value = error instanceof Error ? error.message : '历史数据加载失败';
      if (!history.value) history.value = null;
    }
  } finally {
    if (seq === historySeq) historyLoading.value = false;
  }
}

async function loadProcesses(silent = false) {
  const currentId = nodeId.value;
  if (!currentId) return;
  const seq = ++processSeq;
  if (!silent) processesLoading.value = true;
  processesError.value = '';
  try {
    const response = await api.listProcesses(currentId, processQuery.value.trim(), 50);
    if (seq !== processSeq || currentId !== nodeId.value) return;
    processes.value = response.items;
    processTotal.value = response.total;
  } catch (error) {
    if (seq !== processSeq) return;
    processesError.value = error instanceof Error ? error.message : '进程加载失败';
    processes.value = [];
    processTotal.value = 0;
  } finally {
    if (seq === processSeq) processesLoading.value = false;
  }
}

async function loadPorts(silent = false) {
  const currentId = nodeId.value;
  if (!currentId) return;
  const seq = ++portSeq;
  if (!silent) portsLoading.value = true;
  portsError.value = '';
  try {
    const response = await api.listPorts(currentId);
    if (seq !== portSeq || currentId !== nodeId.value) return;
    ports.value = response.items;
    portsTotal.value = response.total;
  } catch (error) {
    if (seq !== portSeq) return;
    portsError.value = error instanceof Error ? error.message : '端口加载失败';
    ports.value = [];
    portsTotal.value = 0;
  } finally {
    if (seq === portSeq) portsLoading.value = false;
  }
}

const debouncedProcessSearch = useDebounceFn(() => {
  if (online.value) void loadProcesses();
}, 300);

watch(processQuery, () => {
  if (online.value) void debouncedProcessSearch();
});

watch(range, () => {
  void loadHistory();
});

watch(nodeId, () => {
  history.value = null;
  historyError.value = '';
  processes.value = [];
  ports.value = [];
  processTotal.value = 0;
  portsTotal.value = 0;
  processesError.value = '';
  portsError.value = '';
  processQuery.value = '';
  void loadAll();
});

watch(online, (isOnline, wasOnline) => {
  if (isOnline) {
    if (wasOnline === false) {
      void loadProcesses(true);
      void loadPorts(true);
      void loadHistory(true);
    }
    return;
  }
  processes.value = [];
  ports.value = [];
  processTotal.value = 0;
  portsTotal.value = 0;
  processesError.value = '';
  portsError.value = '';
});

async function loadAll() {
  await Promise.allSettled([
    loadHistory(),
    online.value ? loadProcesses() : Promise.resolve(),
    online.value ? loadPorts() : Promise.resolve(),
  ]);
}

async function refreshAll() {
  if (refreshing.value) return;
  refreshing.value = true;
  try {
    await loadAll();
  } finally {
    refreshing.value = false;
  }
}

onMounted(() => {
  void loadAll();
});

useIntervalFn(
  () => {
    if (online.value && document.visibilityState === 'visible') void loadHistory(true);
  },
  30_000,
);

let liveRefreshTick = 0;
useIntervalFn(
  () => {
    if (!online.value || document.visibilityState !== 'visible') return;
    liveRefreshTick += 1;
    void loadProcesses(true);
    if (liveRefreshTick % 2 === 0) void loadPorts(true);
  },
  5000,
);

function askKill(target: ProcessInfo) {
  killError.value = '';
  killTarget.value = target;
}

async function confirmKill(signal: 'SIGTERM' | 'SIGKILL') {
  const target = killTarget.value;
  if (!target || killing.value) return;
  killing.value = true;
  killError.value = '';
  try {
    await api.killProcess(nodeId.value, target.pid, signal);
    killTarget.value = null;
    await loadProcesses(true);
  } catch (error) {
    killError.value = error instanceof Error ? error.message : '结束进程失败';
  } finally {
    killing.value = false;
  }
}

async function confirmRemove() {
  if (removing.value) return;
  removing.value = true;
  removeError.value = '';
  const targetId = nodeId.value;
  try {
    await api.deleteNode(targetId);
    nodesStore.nodes = nodesStore.nodes.filter((item) => item.id !== targetId);
    delete nodesStore.latest[targetId];
    removeOpen.value = false;
    await router.replace({ name: 'dashboard' });
  } catch (error) {
    removeError.value = error instanceof Error ? error.message : '移除节点失败';
  } finally {
    removing.value = false;
  }
}

const chartPoints = computed<TelemetryPoint[]>(() => {
  const base = history.value?.points ?? [];
  const live = latest.value;
  if (!live) return base;
  const livePoint = telemetryPointFromMetrics(live.receivedAt, live.metrics);
  const from = history.value?.from ?? 0;
  if (livePoint.ts < from) return base;
  const last = base[base.length - 1];
  if (!last) return [livePoint];
  if (livePoint.ts <= last.ts) return base;
  return [...base, livePoint];
});

const chartReady = computed(() => history.value !== null && chartPoints.value.length > 0);
const chartTheme = computed(() => {
  void isDark.value;
  return readChartTheme();
});
const cpuMemOption = computed(() => cpuMemoryOption(chartPoints.value, range.value, chartTheme.value));
const networkChartOption = computed(() => networkOption(chartPoints.value, range.value, chartTheme.value));
const diskChartOption = computed(() => diskIoOption(chartPoints.value, range.value, chartTheme.value));
const loadChartOption = computed(() => loadOption(chartPoints.value, range.value, chartTheme.value));

const cpuValue = computed(() => formatPercent(metrics.value?.cpuPercent));
const memoryValue = computed(() => formatPercent(metrics.value?.memory.usagePercent));
const diskValue = computed(() => formatPercent(metrics.value?.disk.usagePercent));
const loadValue = computed(() => formatLoad(metrics.value?.load1));
const uptimeValue = computed(() => formatUptime(metrics.value?.uptimeSeconds));
const rxSpeed = computed(() => (metrics.value ? formatSpeed(metrics.value.network.rxBytesPerSec) : '--'));
const txSpeed = computed(() => (metrics.value ? formatSpeed(metrics.value.network.txBytesPerSec) : '--'));

const memoryDetail = computed(() =>
  metrics.value
    ? `${formatBytes(metrics.value.memory.usedBytes)} / ${formatBytes(metrics.value.memory.totalBytes)}`
    : '--',
);
const diskDetail = computed(() =>
  metrics.value ? `${formatBytes(metrics.value.disk.usedBytes)} / ${formatBytes(metrics.value.disk.totalBytes)}` : '--',
);
const loadDetail = computed(() =>
  metrics.value ? `5m ${formatLoad(metrics.value.load5)} · 15m ${formatLoad(metrics.value.load15)}` : '--',
);
const uptimeDetail = computed(() =>
  metrics.value ? `进程 ${metrics.value.processCount} · Swap ${formatBytes(metrics.value.memory.swapUsedBytes)}` : '--',
);
</script>

<template>
  <div class="mx-auto max-w-[1680px] px-4 py-5 sm:px-6">
    <div v-if="nodesStore.loaded && !node" class="panel flex flex-col items-center justify-center gap-3 py-20">
      <UIcon name="i-lucide-server" class="size-6 text-[var(--app-text-3)]" />
      <p class="text-[13px] text-[var(--app-text-2)]">节点不存在</p>
      <UButton color="neutral" variant="outline" icon="i-lucide-arrow-left" @click="router.push({ name: 'dashboard' })">
        返回节点列表
      </UButton>
    </div>

    <template v-else>
      <div class="mb-4 flex flex-wrap items-start gap-3">
        <div class="min-w-0">
          <div class="flex flex-wrap items-center gap-2">
            <h1 class="page-title truncate">{{ node?.name ?? (nodesStore.loaded ? '节点不存在' : '加载中') }}</h1>
            <span
              class="inline-flex items-center gap-1.5 rounded-[4px] border px-1.5 py-0.5 text-[10.5px] leading-4"
              :class="
                online
                  ? 'border-[var(--app-accent)] bg-[var(--app-accent-soft)] text-[var(--app-accent)]'
                  : 'border-[var(--app-line)] text-[var(--app-text-3)]'
              "
            >
              <span class="status-dot" :data-online="online" />
              {{ online ? '在线' : '离线' }}
            </span>
            <span v-if="node?.group" class="chip">{{ node.group }}</span>
            <span v-if="node?.region" class="chip">{{ node.region }}</span>
            <span v-for="tag in node?.tags ?? []" :key="tag" class="chip">{{ tag }}</span>
          </div>
          <p class="mt-1.5 truncate font-mono text-[11px] text-[var(--app-text-3)]">
            {{ node?.hostname || '--' }}
            <template v-if="node?.info"> · {{ node.info.os }} · {{ node.info.kernel }} · {{ node.info.arch }}</template>
          </p>
        </div>

        <div class="ml-auto flex items-center gap-1.5">
          <UTooltip text="刷新">
            <UButton
              color="neutral"
              variant="outline"
              square
              icon="i-lucide-refresh-cw"
              :loading="refreshing"
              aria-label="刷新"
              @click="refreshAll"
            />
          </UTooltip>
          <UButton
            color="primary"
            icon="i-lucide-terminal"
            :disabled="!online"
            @click="router.push({ name: 'node-terminal', params: { nodeId } })"
          >
            终端
          </UButton>
          <UDropdownMenu :items="nodeMenuItems">
            <UButton color="neutral" variant="outline" square icon="i-lucide-ellipsis" aria-label="节点操作" />
          </UDropdownMenu>
        </div>
      </div>

      <div class="grid grid-cols-2 gap-px overflow-hidden rounded-[6px] border border-[var(--app-line)] bg-[var(--app-line)] md:grid-cols-3 xl:grid-cols-6">
        <div class="flex min-h-[112px] flex-col bg-[var(--app-panel)] px-4 py-3.5">
          <p class="field-label flex items-center gap-1.5"><UIcon name="i-lucide-cpu" class="size-3.5" />CPU</p>
          <p class="mono-value mt-2 text-[21px] font-medium leading-none text-[var(--app-text)]">{{ cpuValue }}</p>
          <div class="mt-2.5"><MetricBar :value="metrics?.cpuPercent" thin /></div>
          <p class="mono-value mt-auto pt-2 text-[10.5px] text-[var(--app-text-3)]">
            {{ metrics ? `${node?.info?.cpuCores ?? '--'} 核 · 负载 ${loadValue}` : '--' }}
          </p>
        </div>
        <div class="flex min-h-[112px] flex-col bg-[var(--app-panel)] px-4 py-3.5">
          <p class="field-label flex items-center gap-1.5"><UIcon name="i-lucide-memory-stick" class="size-3.5" />内存</p>
          <p class="mono-value mt-2 text-[21px] font-medium leading-none text-[var(--app-text)]">{{ memoryValue }}</p>
          <div class="mt-2.5"><MetricBar :value="metrics?.memory.usagePercent" thin /></div>
          <p class="mono-value mt-auto truncate pt-2 text-[10.5px] text-[var(--app-text-3)]">{{ memoryDetail }}</p>
        </div>
        <div class="flex min-h-[112px] flex-col bg-[var(--app-panel)] px-4 py-3.5">
          <p class="field-label flex items-center gap-1.5"><UIcon name="i-lucide-hard-drive" class="size-3.5" />磁盘</p>
          <p class="mono-value mt-2 text-[21px] font-medium leading-none text-[var(--app-text)]">{{ diskValue }}</p>
          <div class="mt-2.5"><MetricBar :value="metrics?.disk.usagePercent" thin /></div>
          <p class="mono-value mt-auto truncate pt-2 text-[10.5px] text-[var(--app-text-3)]">{{ diskDetail }}</p>
        </div>
        <div class="flex min-h-[112px] flex-col bg-[var(--app-panel)] px-4 py-3.5">
          <p class="field-label flex items-center gap-1.5"><UIcon name="i-lucide-gauge" class="size-3.5" />系统负载</p>
          <p class="mono-value mt-2 text-[21px] font-medium leading-none text-[var(--app-text)]">{{ loadValue }}</p>
          <p class="mono-value mt-auto truncate pt-2 text-[10.5px] text-[var(--app-text-3)]">{{ loadDetail }}</p>
        </div>
        <div class="flex min-h-[112px] flex-col bg-[var(--app-panel)] px-4 py-3.5">
          <p class="field-label flex items-center gap-1.5"><UIcon name="i-lucide-network" class="size-3.5" />网络吞吐</p>
          <p class="mono-value mt-2 flex items-center gap-1.5 text-[16px] font-medium leading-none text-[var(--app-text)]">
            <UIcon name="i-lucide-arrow-down" class="size-4 text-[var(--app-accent)]" />{{ rxSpeed }}
          </p>
          <p class="mono-value mt-auto flex items-center gap-1.5 truncate pt-2 text-[11px] text-[var(--app-text-2)]">
            <UIcon name="i-lucide-arrow-up" class="size-3.5 text-[var(--app-warn)]" />{{ txSpeed }}
          </p>
        </div>
        <div class="flex min-h-[112px] flex-col bg-[var(--app-panel)] px-4 py-3.5">
          <p class="field-label flex items-center gap-1.5"><UIcon name="i-lucide-timer" class="size-3.5" />运行时长</p>
          <p class="mono-value mt-2 text-[21px] font-medium leading-none text-[var(--app-text)]">{{ uptimeValue }}</p>
          <p class="mono-value mt-auto truncate pt-2 text-[10.5px] text-[var(--app-text-3)]">{{ uptimeDetail }}</p>
        </div>
      </div>

      <div class="mb-2 mt-5 flex flex-wrap items-center gap-2">
        <h2 class="section-title">监控趋势</h2>
        <span class="font-mono text-[10.5px] text-[var(--app-text-3)]">{{ chartPoints.length }} 点</span>
        <div class="segmented ml-auto">
          <button
            v-for="option in RANGE_OPTIONS"
            :key="option.value"
            type="button"
            :data-active="range === option.value"
            @click="range = option.value"
          >
            {{ option.label }}
          </button>
        </div>
      </div>

      <div class="grid grid-cols-1 gap-3 xl:grid-cols-2">
        <section class="panel px-4 pb-2 pt-3.5">
          <div class="mb-1 flex items-center gap-2">
            <h3 class="section-title">CPU / 内存</h3>
            <div class="ml-auto flex items-center gap-3 text-[10.5px] text-[var(--app-text-3)]">
              <span class="flex items-center gap-1.5"><span class="size-1.5 rounded-full bg-[var(--app-accent)]" />CPU</span>
              <span class="flex items-center gap-1.5"><span class="size-1.5 rounded-full" :style="{ backgroundColor: chartTheme.neutral }" />内存</span>
            </div>
          </div>
          <div class="relative">
            <EChart v-if="chartReady" :option="cpuMemOption" :height="184" />
            <div v-else class="flex h-[184px] flex-col items-center justify-center gap-1.5 text-[12px] text-[var(--app-text-3)]">
              <span>{{ historyError || (historyLoading ? '加载中' : '暂无历史数据') }}</span>
              <button v-if="historyError" type="button" class="text-[11px] text-[var(--app-accent)]" @click="loadHistory()">重试</button>
            </div>
            <div
              v-if="historyLoading && chartReady"
              class="absolute right-1 top-1 size-3 animate-spin rounded-full border border-[var(--app-line-strong)] border-t-[var(--app-accent)]"
              aria-label="加载中"
            />
          </div>
        </section>

        <section class="panel px-4 pb-2 pt-3.5">
          <div class="mb-1 flex items-center gap-2">
            <h3 class="section-title">网络吞吐</h3>
            <div class="ml-auto flex items-center gap-3 text-[10.5px] text-[var(--app-text-3)]">
              <span class="flex items-center gap-1.5"><span class="size-1.5 rounded-full bg-[var(--app-accent)]" />下行</span>
              <span class="flex items-center gap-1.5"><span class="size-1.5 rounded-full bg-[var(--app-warn)]" />上行</span>
            </div>
          </div>
          <EChart v-if="chartReady" :option="networkChartOption" :height="184" />
          <div v-else class="flex h-[184px] items-center justify-center text-[12px] text-[var(--app-text-3)]">
            {{ historyLoading ? '加载中' : '暂无历史数据' }}
          </div>
        </section>

        <section class="panel px-4 pb-2 pt-3.5">
          <div class="mb-1 flex items-center gap-2">
            <h3 class="section-title">磁盘 I/O</h3>
            <div class="ml-auto flex items-center gap-3 text-[10.5px] text-[var(--app-text-3)]">
              <span class="flex items-center gap-1.5"><span class="size-1.5 rounded-full bg-[var(--app-accent)]" />读取</span>
              <span class="flex items-center gap-1.5"><span class="size-1.5 rounded-full bg-[var(--app-warn)]" />写入</span>
            </div>
          </div>
          <EChart v-if="chartReady" :option="diskChartOption" :height="184" />
          <div v-else class="flex h-[184px] items-center justify-center text-[12px] text-[var(--app-text-3)]">
            {{ historyLoading ? '加载中' : '暂无历史数据' }}
          </div>
        </section>

        <section class="panel px-4 pb-2 pt-3.5">
          <div class="mb-1 flex items-center gap-2">
            <h3 class="section-title">系统负载</h3>
            <div class="ml-auto flex items-center gap-3 text-[10.5px] text-[var(--app-text-3)]">
              <span class="flex items-center gap-1.5"><span class="size-1.5 rounded-full bg-[var(--app-accent)]" />1m</span>
              <span class="flex items-center gap-1.5"><span class="size-1.5 rounded-full" :style="{ backgroundColor: chartTheme.neutral }" />5m</span>
              <span class="flex items-center gap-1.5"><span class="size-1.5 rounded-full bg-[var(--app-warn)]" />15m</span>
            </div>
          </div>
          <EChart v-if="chartReady" :option="loadChartOption" :height="184" />
          <div v-else class="flex h-[184px] items-center justify-center text-[12px] text-[var(--app-text-3)]">
            {{ historyLoading ? '加载中' : '暂无历史数据' }}
          </div>
        </section>
      </div>

      <section class="panel mt-4 px-4 py-3.5">
        <h2 class="section-title">系统信息</h2>
        <dl class="mt-3 grid grid-cols-2 gap-x-6 gap-y-3 sm:grid-cols-3 xl:grid-cols-4">
          <div class="min-w-0">
            <dt class="field-label">主机名</dt>
            <dd class="mono-value mt-1 truncate text-[11.5px] text-[var(--app-text)]">{{ node?.hostname || '--' }}</dd>
          </div>
          <div class="min-w-0">
            <dt class="field-label">操作系统</dt>
            <dd class="mono-value mt-1 truncate text-[11.5px] text-[var(--app-text)]">{{ node?.info?.os || '--' }}</dd>
          </div>
          <div class="min-w-0">
            <dt class="field-label">内核</dt>
            <dd class="mono-value mt-1 truncate text-[11.5px] text-[var(--app-text)]">{{ node?.info?.kernel || '--' }}</dd>
          </div>
          <div class="min-w-0">
            <dt class="field-label">架构</dt>
            <dd class="mono-value mt-1 truncate text-[11.5px] text-[var(--app-text)]">{{ node?.info?.arch || '--' }}</dd>
          </div>
          <div class="min-w-0 sm:col-span-2">
            <dt class="field-label">CPU 型号</dt>
            <dd class="mono-value mt-1 truncate text-[11.5px] text-[var(--app-text)]">{{ node?.info?.cpuModel || '--' }}</dd>
          </div>
          <div class="min-w-0">
            <dt class="field-label">核心数</dt>
            <dd class="mono-value mt-1 text-[11.5px] text-[var(--app-text)]">{{ node?.info?.cpuCores ?? '--' }}</dd>
          </div>
          <div class="min-w-0">
            <dt class="field-label">内存总量</dt>
            <dd class="mono-value mt-1 text-[11.5px] text-[var(--app-text)]">{{ node?.info ? formatBytes(node.info.totalMemoryBytes) : '--' }}</dd>
          </div>
          <div class="min-w-0">
            <dt class="field-label">磁盘容量</dt>
            <dd class="mono-value mt-1 text-[11.5px] text-[var(--app-text)]">{{ node?.info ? formatBytes(node.info.totalDiskBytes) : '--' }}</dd>
          </div>
          <div class="min-w-0">
            <dt class="field-label">Agent 版本</dt>
            <dd class="mono-value mt-1 text-[11.5px] text-[var(--app-text)]">{{ node?.agentVersion || '--' }}</dd>
          </div>
          <div class="min-w-0">
            <dt class="field-label">最近心跳</dt>
            <dd class="mono-value mt-1 text-[11.5px] text-[var(--app-text)]">{{ formatDateTime(node?.lastSeenAt) }}</dd>
          </div>
          <div class="min-w-0 sm:col-span-2">
            <dt class="field-label">节点 ID</dt>
            <dd class="mono-value mt-1 truncate text-[11.5px] text-[var(--app-text)]">{{ node?.id || '--' }}</dd>
          </div>
        </dl>
      </section>

      <div class="mt-4 grid grid-cols-1 gap-4 xl:grid-cols-2">
        <section class="panel overflow-hidden">
          <div class="flex h-11 items-center gap-2 border-b border-[var(--app-line)] px-3.5">
            <h2 class="section-title">进程</h2>
            <span class="font-mono text-[10.5px] text-[var(--app-text-3)]">{{ processTotal }}</span>
            <div class="ml-auto flex items-center gap-1">
              <div class="relative">
                <UIcon name="i-lucide-search" class="pointer-events-none absolute left-2 top-1/2 size-3.5 -translate-y-1/2 text-[var(--app-text-3)]" />
                <input
                  v-model="processQuery"
                  class="field-input h-7 w-[168px] pl-7 text-[11.5px]"
                  placeholder="搜索进程"
                  aria-label="搜索进程"
                  :disabled="!online"
                />
              </div>
              <UButton
                color="neutral"
                variant="ghost"
                square
                size="xs"
                icon="i-lucide-refresh-cw"
                :loading="processesLoading"
                :disabled="!online"
                aria-label="刷新进程"
                @click="loadProcesses()"
              />
            </div>
          </div>
          <div class="max-h-[300px] overflow-auto">
            <table class="data-table">
              <thead>
                <tr>
                  <th class="w-[68px]">PID</th>
                  <th>进程</th>
                  <th class="w-[76px]">用户</th>
                  <th class="w-[62px] text-right">CPU</th>
                  <th class="w-[86px] text-right">内存</th>
                  <th class="w-[58px]" />
                </tr>
              </thead>
              <tbody>
                <tr v-if="!online">
                  <td colspan="6" class="py-9 text-center text-[12px] text-[var(--app-text-3)]">节点离线</td>
                </tr>
                <tr v-else-if="processesLoading && processes.length === 0">
                  <td colspan="6" class="py-9 text-center text-[12px] text-[var(--app-text-3)]">加载中</td>
                </tr>
                <tr v-else-if="processesError">
                  <td colspan="6" class="py-9 text-center text-[12px] text-[var(--app-text-3)]">
                    {{ processesError }}
                    <button type="button" class="ml-1 text-[var(--app-accent)]" @click="loadProcesses()">重试</button>
                  </td>
                </tr>
                <tr v-else-if="processes.length === 0">
                  <td colspan="6" class="py-9 text-center text-[12px] text-[var(--app-text-3)]">无匹配进程</td>
                </tr>
                <template v-else>
                  <tr v-for="proc in processes" :key="proc.pid">
                    <td class="mono-value text-[11px] text-[var(--app-text-2)]">{{ proc.pid }}</td>
                    <td class="max-w-0">
                      <p class="truncate text-[12px] font-medium text-[var(--app-text)]">{{ proc.name }}</p>
                      <p class="truncate font-mono text-[10px] text-[var(--app-text-3)]" :title="proc.command">{{ proc.command }}</p>
                    </td>
                    <td class="truncate text-[11.5px] text-[var(--app-text-2)]">{{ proc.user }}</td>
                    <td class="mono-value text-right text-[11px]">{{ proc.cpuPercent.toFixed(1) }}%</td>
                    <td class="text-right">
                      <p class="mono-value text-[11px]">{{ proc.memoryPercent.toFixed(1) }}%</p>
                      <p class="mono-value text-[10px] text-[var(--app-text-3)]">{{ formatBytes(proc.rssBytes) }}</p>
                    </td>
                    <td class="text-right">
                      <button
                        type="button"
                        class="rounded-[4px] px-1.5 py-1 text-[11px] text-[var(--app-text-3)] transition-colors duration-150 hover:bg-[var(--app-danger-soft)] hover:text-[var(--app-danger)] disabled:cursor-not-allowed disabled:opacity-40"
                        :disabled="proc.pid <= 1"
                        @click="askKill(proc)"
                      >
                        结束
                      </button>
                    </td>
                  </tr>
                </template>
              </tbody>
            </table>
          </div>
        </section>

        <section class="panel overflow-hidden">
          <div class="flex h-11 items-center gap-2 border-b border-[var(--app-line)] px-3.5">
            <h2 class="section-title">监听端口</h2>
            <span class="font-mono text-[10.5px] text-[var(--app-text-3)]">{{ portsTotal }}</span>
            <div class="ml-auto flex items-center gap-1">
              <UButton
                color="neutral"
                variant="ghost"
                square
                size="xs"
                icon="i-lucide-refresh-cw"
                :loading="portsLoading"
                :disabled="!online"
                aria-label="刷新端口"
                @click="loadPorts()"
              />
            </div>
          </div>
          <div class="max-h-[300px] overflow-auto">
            <table class="data-table">
              <thead>
                <tr>
                  <th>地址</th>
                  <th class="w-[72px] text-right">端口</th>
                  <th class="w-[64px]">协议</th>
                  <th class="w-[170px]">进程</th>
                </tr>
              </thead>
              <tbody>
                <tr v-if="!online">
                  <td colspan="4" class="py-9 text-center text-[12px] text-[var(--app-text-3)]">节点离线</td>
                </tr>
                <tr v-else-if="portsLoading && ports.length === 0">
                  <td colspan="4" class="py-9 text-center text-[12px] text-[var(--app-text-3)]">加载中</td>
                </tr>
                <tr v-else-if="portsError">
                  <td colspan="4" class="py-9 text-center text-[12px] text-[var(--app-text-3)]">
                    {{ portsError }}
                    <button type="button" class="ml-1 text-[var(--app-accent)]" @click="loadPorts()">重试</button>
                  </td>
                </tr>
                <tr v-else-if="ports.length === 0">
                  <td colspan="4" class="py-9 text-center text-[12px] text-[var(--app-text-3)]">暂无监听端口</td>
                </tr>
                <template v-else>
                  <tr v-for="port in ports" :key="`${port.protocol}-${port.address}-${port.port}`">
                    <td class="mono-value text-[11px] text-[var(--app-text)]">{{ port.address }}</td>
                    <td class="mono-value text-right text-[11px] text-[var(--app-text)]">{{ port.port }}</td>
                    <td class="font-mono text-[10px] uppercase text-[var(--app-text-3)]">{{ port.protocol }}</td>
                    <td class="max-w-0">
                      <template v-if="port.pid && port.process">
                        <p class="truncate text-[11.5px] text-[var(--app-text)]">{{ port.process }}</p>
                        <p class="mono-value text-[10px] text-[var(--app-text-3)]">pid {{ port.pid }}</p>
                      </template>
                      <span v-else class="font-mono text-[11px] text-[var(--app-text-3)]">--</span>
                    </td>
                  </tr>
                </template>
              </tbody>
            </table>
          </div>
        </section>
      </div>
    </template>

    <UModal
      v-model:open="killOpen"
      :ui="{
        content: 'max-w-[420px] overflow-hidden p-0',
        header: 'p-0',
        body: 'p-0',
        footer: 'border-t border-[var(--app-line)] px-4 py-3',
      }"
    >
      <template #header="{ close }">
        <div class="flex w-full items-center justify-between border-b border-[var(--app-line)] py-3 pl-4 pr-2">
          <h2 class="text-[14px] font-semibold text-[var(--app-text)]">结束进程</h2>
          <UButton color="neutral" variant="ghost" square size="sm" icon="i-lucide-x" aria-label="关闭" @click="close" />
        </div>
      </template>
      <template #body>
        <div class="space-y-2 px-4 py-4">
          <p class="text-[12.5px] text-[var(--app-text)]">
            <span class="font-mono">{{ killTarget?.pid }}</span>
            <span class="mx-1.5 text-[var(--app-text-3)]">·</span>
            {{ killTarget?.name }}
          </p>
          <p v-if="killTarget" class="truncate font-mono text-[10.5px] text-[var(--app-text-3)]" :title="killTarget.command">
            {{ killTarget.command }}
          </p>
          <p v-if="killError" class="text-[12px] text-[var(--app-danger)]">{{ killError }}</p>
        </div>
      </template>
      <template #footer>
        <div class="flex w-full items-center justify-end gap-2">
          <UButton color="neutral" variant="ghost" :disabled="killing" @click="killOpen = false">取消</UButton>
          <UButton color="error" variant="outline" :disabled="killing" @click="confirmKill('SIGKILL')">强制结束</UButton>
          <UButton color="error" :loading="killing" @click="confirmKill('SIGTERM')">结束进程</UButton>
        </div>
      </template>
    </UModal>

    <UModal
      v-model:open="removeOpen"
      :ui="{
        content: 'max-w-[420px] overflow-hidden p-0',
        header: 'p-0',
        body: 'p-0',
        footer: 'border-t border-[var(--app-line)] px-4 py-3',
      }"
    >
      <template #header="{ close }">
        <div class="flex w-full items-center justify-between border-b border-[var(--app-line)] py-3 pl-4 pr-2">
          <h2 class="text-[14px] font-semibold text-[var(--app-text)]">移除节点</h2>
          <UButton color="neutral" variant="ghost" square size="sm" icon="i-lucide-x" aria-label="关闭" @click="close" />
        </div>
      </template>
      <template #body>
        <div class="space-y-2 px-4 py-4">
          <p class="text-[12.5px] leading-6 text-[var(--app-text)]">
            移除节点「{{ node?.name }}」并断开当前连接。
          </p>
          <p v-if="removeError" class="text-[12px] text-[var(--app-danger)]">{{ removeError }}</p>
        </div>
      </template>
      <template #footer>
        <div class="flex w-full items-center justify-end gap-2">
          <UButton color="neutral" variant="ghost" :disabled="removing" @click="removeOpen = false">取消</UButton>
          <UButton color="error" :loading="removing" @click="confirmRemove">移除节点</UButton>
        </div>
      </template>
    </UModal>
  </div>
</template>
