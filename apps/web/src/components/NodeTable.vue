<script setup lang="ts">
import type { NodeView } from '@xekipanel/protocol';
import { useRouter } from 'vue-router';
import { useNodesStore } from '@/stores/nodes';
import { formatBytes, formatLoad, formatPercent, formatSpeed, formatUptime } from '@/utils/format';
import MetricBar from './MetricBar.vue';

defineProps<{ nodes: NodeView[] }>();

const router = useRouter();
const nodesStore = useNodesStore();

function openNode(nodeId: string) {
  void router.push({ name: 'node-overview', params: { nodeId } });
}
</script>

<template>
  <div class="panel overflow-x-auto">
    <table class="data-table min-w-[1080px]">
      <thead>
        <tr>
          <th class="w-[240px]">节点</th>
          <th class="w-[150px]">分组 / 地区</th>
          <th class="w-[124px]">CPU</th>
          <th class="w-[124px]">内存</th>
          <th class="w-[124px]">磁盘</th>
          <th class="w-[150px]">网络 ↓ / ↑</th>
          <th class="w-[128px]">负载 1 / 5 / 15</th>
          <th class="w-[96px]">运行时长</th>
          <th class="w-[140px]">累计流量 ↓ / ↑</th>
        </tr>
      </thead>
      <tbody>
        <tr
          v-for="node in nodes"
          :key="node.id"
          tabindex="0"
          class="cursor-pointer outline-none focus-visible:bg-[var(--app-panel-2)]"
          @click="openNode(node.id)"
          @keydown.enter="openNode(node.id)"
        >
          <td>
            <div class="flex items-center gap-2.5">
              <span class="status-dot" :data-online="node.status === 'online'" />
              <div class="min-w-0">
                <p class="truncate text-[12.5px] font-medium text-[var(--app-text)]">{{ node.name }}</p>
                <p class="truncate font-mono text-[10.5px] text-[var(--app-text-3)]">{{ node.hostname || '--' }}</p>
              </div>
            </div>
          </td>
          <td>
            <div class="flex flex-wrap gap-1">
              <span class="chip">{{ node.group || '未分组' }}</span>
              <span v-if="node.region" class="chip">{{ node.region }}</span>
            </div>
          </td>
          <td>
            <div class="flex items-center gap-2">
              <span class="mono-value w-[48px] text-right text-[11.5px]">{{ formatPercent(nodesStore.latest[node.id]?.metrics.cpuPercent) }}</span>
              <div class="w-[48px]"><MetricBar :value="nodesStore.latest[node.id]?.metrics.cpuPercent" thin /></div>
            </div>
          </td>
          <td>
            <div class="flex items-center gap-2">
              <span class="mono-value w-[48px] text-right text-[11.5px]">{{ formatPercent(nodesStore.latest[node.id]?.metrics.memory.usagePercent) }}</span>
              <div class="w-[48px]"><MetricBar :value="nodesStore.latest[node.id]?.metrics.memory.usagePercent" thin /></div>
            </div>
          </td>
          <td>
            <div class="flex items-center gap-2">
              <span class="mono-value w-[48px] text-right text-[11.5px]">{{ formatPercent(nodesStore.latest[node.id]?.metrics.disk.usagePercent) }}</span>
              <div class="w-[48px]"><MetricBar :value="nodesStore.latest[node.id]?.metrics.disk.usagePercent" thin /></div>
            </div>
          </td>
          <td>
            <p class="mono-value text-[11px] leading-[18px] text-[var(--app-text)]">
              ↓ {{ nodesStore.latest[node.id] ? formatSpeed(nodesStore.latest[node.id]!.metrics.network.rxBytesPerSec) : '--' }}
            </p>
            <p class="mono-value text-[11px] leading-[18px] text-[var(--app-text-2)]">
              ↑ {{ nodesStore.latest[node.id] ? formatSpeed(nodesStore.latest[node.id]!.metrics.network.txBytesPerSec) : '--' }}
            </p>
          </td>
          <td>
            <span class="mono-value text-[11px] text-[var(--app-text)]">
              {{ formatLoad(nodesStore.latest[node.id]?.metrics.load1) }}
              <span class="text-[var(--app-text-3)]">
                / {{ formatLoad(nodesStore.latest[node.id]?.metrics.load5) }} / {{ formatLoad(nodesStore.latest[node.id]?.metrics.load15) }}
              </span>
            </span>
          </td>
          <td>
            <span class="mono-value text-[11.5px]">{{ formatUptime(nodesStore.latest[node.id]?.metrics.uptimeSeconds) }}</span>
          </td>
          <td>
            <p class="mono-value text-[10.5px] leading-[18px]">↓ {{ nodesStore.latest[node.id] ? formatBytes(nodesStore.latest[node.id]!.metrics.network.rxTotalBytes) : '--' }}</p>
            <p class="mono-value text-[10.5px] leading-[18px] text-[var(--app-text-2)]">↑ {{ nodesStore.latest[node.id] ? formatBytes(nodesStore.latest[node.id]!.metrics.network.txTotalBytes) : '--' }}</p>
          </td>
        </tr>
      </tbody>
    </table>
  </div>
</template>
