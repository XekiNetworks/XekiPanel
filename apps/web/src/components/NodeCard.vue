<script setup lang="ts">
import type { NodeView, TelemetryUpdate } from '@xekipanel/protocol';
import { computed } from 'vue';
import {
  formatBytes,
  formatLoad,
  formatPercent,
  formatSpeed,
  formatUptime,
} from '@/utils/format';
import MetricBar from './MetricBar.vue';

const props = defineProps<{
  node: NodeView;
  telemetry?: TelemetryUpdate;
  index: number;
}>();

const metrics = computed(() => props.telemetry?.metrics ?? null);
const online = computed(() => props.node.status === 'online');
const visibleTags = computed(() => props.node.tags.slice(0, 2));
const extraTags = computed(() => Math.max(0, props.node.tags.length - 2));
const hasMeta = computed(() => Boolean(props.node.group || props.node.region || props.node.tags.length));
</script>

<template>
  <RouterLink
    :to="{ name: 'node-overview', params: { nodeId: node.id } }"
    v-motion
    :initial="{ opacity: 0, y: 6 }"
    :enter="{
      opacity: 1,
      y: 0,
      transition: { duration: 180, ease: 'easeOut', delay: Math.min(index * 24, 120) },
    }"
    class="group panel block p-4 transition-[border-color,box-shadow] duration-200 ease-out hover:border-[var(--app-line-strong)] hover:shadow-[0_1px_3px_rgba(0,0,0,0.07)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--app-accent)]"
    :class="online ? '' : 'bg-[color-mix(in_srgb,var(--app-panel)_80%,var(--app-bg))]'"
  >
    <div class="flex items-start gap-2.5">
      <span class="status-dot mt-[6px]" :data-online="online" />
      <div class="min-w-0 flex-1">
        <div class="flex items-center gap-2">
          <h3 class="truncate text-[13.5px] font-medium leading-5 text-[var(--app-text)]">{{ node.name }}</h3>
          <span
            class="ml-auto shrink-0 font-mono text-[10px]"
            :class="online ? 'text-[var(--app-accent)]' : 'text-[var(--app-text-3)]'"
          >
            {{ online ? '在线' : '离线' }}
          </span>
        </div>
        <p class="mt-0.5 truncate font-mono text-[10.5px] leading-4 text-[var(--app-text-3)]">
          {{ node.hostname || '--' }}<template v-if="node.info"> · {{ node.info.arch }} · {{ node.info.os }}</template>
        </p>
      </div>
    </div>

    <div v-if="hasMeta" class="mt-2.5 flex flex-wrap gap-1">
      <span v-if="node.group" class="chip">{{ node.group }}</span>
      <span v-if="node.region" class="chip">{{ node.region }}</span>
      <span v-for="tag in visibleTags" :key="tag" class="chip">{{ tag }}</span>
      <span v-if="extraTags > 0" class="chip">+{{ extraTags }}</span>
    </div>

    <div class="mt-3.5 space-y-2.5">
      <div>
        <div class="mb-1.5 flex items-baseline justify-between">
          <span class="field-label">CPU</span>
          <span class="mono-value text-[11.5px] text-[var(--app-text)]">{{ formatPercent(metrics?.cpuPercent) }}</span>
        </div>
        <MetricBar :value="metrics?.cpuPercent" />
      </div>
      <div>
        <div class="mb-1.5 flex items-baseline justify-between">
          <span class="field-label">内存</span>
          <span class="mono-value text-[11.5px] text-[var(--app-text)]">{{ formatPercent(metrics?.memory.usagePercent) }}</span>
        </div>
        <MetricBar :value="metrics?.memory.usagePercent" />
      </div>
      <div>
        <div class="mb-1.5 flex items-baseline justify-between">
          <span class="field-label">磁盘</span>
          <span class="mono-value text-[11.5px] text-[var(--app-text)]">{{ formatPercent(metrics?.disk.usagePercent) }}</span>
        </div>
        <MetricBar :value="metrics?.disk.usagePercent" />
      </div>
    </div>

    <div class="mt-3.5 grid grid-cols-2 gap-3 border-t border-[var(--app-line)] pt-2.5">
      <div class="flex min-w-0 items-center gap-1.5">
        <UIcon name="i-lucide-arrow-down" class="size-3.5 shrink-0 text-[var(--app-accent)]" />
        <span class="mono-value truncate text-[11.5px] text-[var(--app-text)]">
          {{ metrics ? formatSpeed(metrics.network.rxBytesPerSec) : '--' }}
        </span>
      </div>
      <div class="flex min-w-0 items-center gap-1.5">
        <UIcon name="i-lucide-arrow-up" class="size-3.5 shrink-0 text-[var(--app-warn)]" />
        <span class="mono-value truncate text-[11.5px] text-[var(--app-text)]">
          {{ metrics ? formatSpeed(metrics.network.txBytesPerSec) : '--' }}
        </span>
      </div>
    </div>

    <div class="mt-2.5 grid grid-cols-3 gap-2 border-t border-[var(--app-line)] pt-2.5">
      <div class="min-w-0">
        <p class="field-label">负载</p>
        <p class="mono-value mt-1 truncate text-[11.5px] text-[var(--app-text)]">{{ formatLoad(metrics?.load1) }}</p>
      </div>
      <div class="min-w-0">
        <p class="field-label">运行</p>
        <p class="mono-value mt-1 truncate text-[11.5px] text-[var(--app-text)]">{{ formatUptime(metrics?.uptimeSeconds) }}</p>
      </div>
      <div class="min-w-0">
        <p class="field-label">累计流量</p>
        <p class="mono-value mt-1 truncate text-[10.5px] leading-4 text-[var(--app-text-2)]">
          ↓ {{ metrics ? formatBytes(metrics.network.rxTotalBytes) : '--' }}
        </p>
        <p class="mono-value truncate text-[10.5px] leading-4 text-[var(--app-text-2)]">
          ↑ {{ metrics ? formatBytes(metrics.network.txTotalBytes) : '--' }}
        </p>
      </div>
    </div>
  </RouterLink>
</template>
