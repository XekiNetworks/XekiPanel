<script setup lang="ts">
import { useEventListener } from '@vueuse/core';
import { computed, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { useNodesStore } from '@/stores/nodes';

interface PaletteNodeItem {
  id: string;
  label: string;
  description: string;
  suffix: string;
  slot: string;
  status?: 'online' | 'offline';
}

interface PaletteGroup {
  id: string;
  label: string;
  items: PaletteNodeItem[];
}

const nodesStore = useNodesStore();
const route = useRoute();
const router = useRouter();

const open = ref(false);
const search = ref('');
const groupFilter = ref('__all__');

const activeNodeId = computed(() => (typeof route.params.nodeId === 'string' ? route.params.nodeId : null));
const activeNode = computed(() => (activeNodeId.value ? nodesStore.nodeById(activeNodeId.value) : undefined));
const shortcutLabel = computed(() => (/Mac|iPhone|iPad/.test(navigator.platform) ? '⌘K' : 'Ctrl K'));

const groupOptions = computed(() => {
  const options = [{ value: '__all__', label: '全部' }];
  for (const group of nodesStore.groups) options.push({ value: group, label: group });
  if (nodesStore.nodes.some((node) => !node.group)) options.push({ value: '', label: '未分组' });
  return options;
});

const filteredNodes = computed(() =>
  groupFilter.value === '__all__'
    ? nodesStore.nodes
    : nodesStore.nodes.filter((node) => node.group === groupFilter.value),
);

function toItem(node: (typeof nodesStore.nodes)[number]): PaletteNodeItem {
  return {
    id: node.id,
    label: node.name,
    description: `${node.group || '未分组'}${node.region ? ` · ${node.region}` : ''}`,
    suffix: node.hostname || '--',
    slot: 'node',
    status: node.status,
  };
}

const paletteGroups = computed<PaletteGroup[]>(() => {
  const result: PaletteGroup[] = [];
  if (groupFilter.value === '__all__') {
    result.push({
      id: 'global',
      label: '全局',
      items: [
        {
          id: '__global__',
          label: '全部节点',
          description: '全局监控视图',
          suffix: `${nodesStore.onlineCount}/${nodesStore.nodes.length} 在线`,
          slot: 'global',
        },
      ],
    });
  }
  const online = filteredNodes.value.filter((node) => node.status === 'online').map(toItem);
  const offline = filteredNodes.value.filter((node) => node.status !== 'online').map(toItem);
  if (online.length > 0) result.push({ id: 'online', label: `在线 · ${online.length}`, items: online });
  if (offline.length > 0) result.push({ id: 'offline', label: `离线 · ${offline.length}`, items: offline });
  return result;
});

watch(open, (isOpen) => {
  if (isOpen) {
    groupFilter.value = '__all__';
    search.value = '';
  }
});

// Capture phase is required: xterm handles Ctrl+K as a shell chord and would otherwise swallow the shortcut.
useEventListener(
  window,
  'keydown',
  (event: KeyboardEvent) => {
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
      event.preventDefault();
      event.stopPropagation();
      open.value = !open.value;
    }
  },
  { capture: true },
);

function pickNode(nodeId: string) {
  open.value = false;
  if (nodeId === '__global__') {
    if (route.name !== 'dashboard') void router.push({ name: 'dashboard' });
    return;
  }
  if (nodeId === activeNodeId.value) return;
  const currentName = typeof route.name === 'string' ? route.name : '';
  if (activeNodeId.value && currentName.startsWith('node-')) {
    // Stay on the same module while switching machines; drop module-local query (file path, container target).
    void router.replace({ name: currentName, params: { ...route.params, nodeId }, query: {} });
  } else {
    void router.push({ name: 'node-overview', params: { nodeId } });
  }
}

function handlePaletteSelect(value: unknown) {
  const nodeId = typeof value === 'string' ? value : (value as { id?: unknown } | null)?.id;
  if (typeof nodeId === 'string') pickNode(nodeId);
}
</script>

<template>
  <button
    type="button"
    class="flex h-9 min-w-0 max-w-[360px] items-center gap-2 rounded-[6px] border border-[var(--app-line)] bg-[var(--app-panel-2)] px-2.5 text-left transition-colors duration-150 hover:border-[var(--app-line-strong)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--app-accent)]"
    aria-label="切换服务器"
    @click="open = true"
  >
    <template v-if="activeNodeId">
      <span class="status-dot" :data-online="activeNode?.status === 'online'" />
      <span
        :key="activeNodeId"
        v-motion
        :initial="{ opacity: 0.4, x: -3 }"
        :enter="{ opacity: 1, x: 0, transition: { duration: 180, ease: 'easeOut' } }"
        class="min-w-0 truncate text-[12.5px] font-medium text-[var(--app-text)]"
      >
        {{ activeNode?.name ?? '未知节点' }}
      </span>
      <span v-if="activeNode" class="hidden min-w-0 truncate text-[11px] text-[var(--app-text-3)] md:inline">
        {{ activeNode.group || '未分组' }}<template v-if="activeNode.region"> · {{ activeNode.region }}</template>
      </span>
    </template>
    <template v-else>
      <UIcon name="i-lucide-layers" class="size-4 shrink-0 text-[var(--app-accent)]" />
      <span class="truncate text-[12.5px] font-medium text-[var(--app-text)]">全部节点</span>
      <span class="font-mono text-[11px] tabular-nums text-[var(--app-text-3)]">
        {{ nodesStore.onlineCount }}/{{ nodesStore.nodes.length }}
      </span>
    </template>

    <span class="ml-auto flex shrink-0 items-center gap-1.5 pl-1">
      <kbd
        class="hidden items-center rounded-[3px] border border-[var(--app-line)] bg-[var(--app-panel)] px-1.5 py-0.5 font-mono text-[9px] leading-none text-[var(--app-text-3)] md:inline-flex"
      >
        {{ shortcutLabel }}
      </kbd>
      <UIcon name="i-lucide-chevron-down" class="size-3.5 text-[var(--app-text-3)]" />
    </span>
  </button>

  <UModal
    v-model:open="open"
    :ui="{ content: 'max-w-[620px] overflow-hidden p-0', header: 'p-0', body: 'p-0' }"
  >
    <template #header="{ close }">
      <div class="flex w-full items-center justify-between border-b border-[var(--app-line)] py-3 pl-4 pr-2">
        <div class="flex items-center gap-2.5">
          <h2 class="text-[14px] font-semibold text-[var(--app-text)]">切换服务器</h2>
          <span class="font-mono text-[11px] tabular-nums text-[var(--app-text-3)]">
            {{ nodesStore.onlineCount }}/{{ nodesStore.nodes.length }} 在线
          </span>
        </div>
        <UButton color="neutral" variant="ghost" square size="sm" icon="i-lucide-x" aria-label="关闭" @click="close" />
      </div>
    </template>

    <template #body>
      <div
        v-motion
        :initial="{ opacity: 0, y: 4 }"
        :enter="{ opacity: 1, y: 0, transition: { duration: 180, ease: 'easeOut' } }"
      >
        <div v-if="groupOptions.length > 2" class="flex flex-wrap items-center gap-1.5 border-b border-[var(--app-line)] px-4 py-2.5">
          <button
            v-for="option in groupOptions"
            :key="option.value"
            type="button"
            class="h-6 rounded-[4px] border px-2 text-[11px] transition-colors duration-150"
            :class="
              groupFilter === option.value
                ? 'border-[var(--app-accent)] bg-[var(--app-accent-soft)] text-[var(--app-accent)]'
                : 'border-[var(--app-line)] text-[var(--app-text-2)] hover:bg-[var(--app-panel-2)] hover:text-[var(--app-text)]'
            "
            @click="groupFilter = option.value"
          >
            {{ option.label }}
          </button>
        </div>

        <UCommandPalette
          v-model:search-term="search"
          :groups="paletteGroups"
          :close="false"
          placeholder="搜索节点、分组或地区"
          :fuse="{ fuseOptions: { threshold: 0.25, ignoreLocation: true, keys: ['label', 'description', 'suffix'] }, resultLimit: 30, matchAllWhenSearchEmpty: true }"
          class="bg-transparent"
          @update:model-value="handlePaletteSelect"
        >
          <template #node-leading="{ item }">
            <span class="status-dot" :data-online="item.status === 'online'" />
          </template>
          <template #global-leading>
            <UIcon name="i-lucide-layers" class="size-4 text-[var(--app-accent)]" />
          </template>
          <template #empty>
            <span class="text-[12px] text-[var(--app-text-3)]">没有匹配的节点</span>
          </template>
          <template #footer>
            <div class="flex items-center gap-3 border-t border-[var(--app-line)] px-4 py-2.5 text-[10px] text-[var(--app-text-3)]">
              <span class="flex items-center gap-1"><UIcon name="i-lucide-corner-down-left" class="size-3" />打开</span>
              <span class="flex items-center gap-1"><UIcon name="i-lucide-arrow-up" class="size-3" /><UIcon name="i-lucide-arrow-down" class="size-3" />选择</span>
              <span class="ml-auto font-mono">Esc</span>
            </div>
          </template>
        </UCommandPalette>
      </div>
    </template>
  </UModal>
</template>
