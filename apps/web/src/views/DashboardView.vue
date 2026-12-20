<script setup lang="ts">
import { useStorage } from '@vueuse/core';
import { computed, ref } from 'vue';
import AddNodeModal from '@/components/AddNodeModal.vue';
import NodeCard from '@/components/NodeCard.vue';
import NodeTable from '@/components/NodeTable.vue';
import { useNodesStore } from '@/stores/nodes';

const nodesStore = useNodesStore();
const viewMode = useStorage<'cards' | 'list'>('xekipanel.node-view-mode', 'cards');

const search = ref('');
const groupFilter = ref('__all__');
const regionFilter = ref('__all__');
const addOpen = ref(false);

const groupOptions = computed(() => {
  const options = [{ value: '__all__', label: '全部分组' }];
  for (const group of nodesStore.groups) options.push({ value: group, label: group });
  if (nodesStore.nodes.some((node) => !node.group)) options.push({ value: '', label: '未分组' });
  return options;
});

const regionOptions = computed(() => {
  const options = [{ value: '__all__', label: '全部地区' }];
  for (const region of nodesStore.regions) options.push({ value: region, label: region });
  if (nodesStore.nodes.some((node) => !node.region)) options.push({ value: '', label: '未设置' });
  return options;
});

const filteredNodes = computed(() => {
  const keyword = search.value.trim().toLowerCase();
  const list = nodesStore.nodes.filter((node) => {
    if (groupFilter.value !== '__all__' && node.group !== groupFilter.value) return false;
    if (regionFilter.value !== '__all__' && node.region !== regionFilter.value) return false;
    if (!keyword) return true;
    const haystack = [
      node.name,
      node.hostname,
      node.group,
      node.region,
      node.tags.join(' '),
      node.info?.os ?? '',
      node.info?.arch ?? '',
    ]
      .join(' ')
      .toLowerCase();
    return haystack.includes(keyword);
  });
  return [...list].sort((a, b) => {
    if (a.status !== b.status) return a.status === 'online' ? -1 : 1;
    return a.name.localeCompare(b.name, 'zh-CN');
  });
});

const hasActiveFilters = computed(
  () => search.value.trim() !== '' || groupFilter.value !== '__all__' || regionFilter.value !== '__all__',
);

function clearFilters() {
  search.value = '';
  groupFilter.value = '__all__';
  regionFilter.value = '__all__';
}
</script>

<template>
  <div class="mx-auto max-w-[1680px] px-4 py-5 sm:px-6">
    <div class="mb-4 flex items-center gap-3">
      <h1 class="page-title">节点</h1>
      <span class="font-mono text-[11px] tabular-nums text-[var(--app-text-3)]">
        {{ nodesStore.onlineCount }}/{{ nodesStore.nodes.length }} 在线
      </span>
      <UButton class="ml-auto" color="primary" icon="i-lucide-plus" @click="addOpen = true">添加节点</UButton>
    </div>

    <div class="mb-4 flex flex-wrap items-center gap-2">
      <div class="relative">
        <UIcon
          name="i-lucide-search"
          class="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-[var(--app-text-3)]"
        />
        <input
          v-model="search"
          class="field-input h-8 w-[210px] pl-8 text-[12px]"
          placeholder="搜索节点"
          aria-label="搜索节点"
        />
      </div>

      <select v-if="groupOptions.length > 2" v-model="groupFilter" class="field-input h-8 w-[132px] text-[12px]" aria-label="按分组筛选">
        <option v-for="option in groupOptions" :key="option.value" :value="option.value">{{ option.label }}</option>
      </select>
      <select v-if="regionOptions.length > 2" v-model="regionFilter" class="field-input h-8 w-[124px] text-[12px]" aria-label="按地区筛选">
        <option v-for="option in regionOptions" :key="option.value" :value="option.value">{{ option.label }}</option>
      </select>

      <button
        v-if="hasActiveFilters"
        type="button"
        class="h-8 rounded-[4px] px-2 text-[12px] text-[var(--app-text-3)] transition-colors duration-150 hover:text-[var(--app-text)]"
        @click="clearFilters"
      >
        清除筛选
      </button>

      <div class="ml-auto">
        <div class="segmented" role="group" aria-label="视图切换">
          <button
            type="button"
            :data-active="viewMode === 'cards'"
            aria-label="卡片视图"
            title="卡片视图"
            @click="viewMode = 'cards'"
          >
            <UIcon name="i-lucide-layout-grid" class="size-3.5" />
          </button>
          <button
            type="button"
            :data-active="viewMode === 'list'"
            aria-label="列表视图"
            title="列表视图"
            @click="viewMode = 'list'"
          >
            <UIcon name="i-lucide-list" class="size-4" />
          </button>
        </div>
      </div>
    </div>

    <div v-if="!nodesStore.loaded" class="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4">
      <div v-for="index in 3" :key="index" class="panel h-[228px] animate-pulse bg-[var(--app-panel-2)]" />
    </div>

    <div v-else-if="nodesStore.nodes.length === 0" class="panel flex flex-col items-center justify-center gap-3 py-20">
      <UIcon name="i-lucide-layers" class="size-6 text-[var(--app-text-3)]" />
      <p class="text-[13px] text-[var(--app-text-2)]">暂无节点</p>
      <UButton color="primary" icon="i-lucide-plus" @click="addOpen = true">添加节点</UButton>
    </div>

    <div v-else-if="filteredNodes.length === 0" class="panel flex flex-col items-center justify-center gap-3 py-20">
      <UIcon name="i-lucide-search" class="size-6 text-[var(--app-text-3)]" />
      <p class="text-[13px] text-[var(--app-text-2)]">没有匹配的节点</p>
      <UButton color="neutral" variant="outline" @click="clearFilters">清除筛选</UButton>
    </div>

    <div v-else-if="viewMode === 'cards'" class="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4">
      <NodeCard
        v-for="(node, index) in filteredNodes"
        :key="node.id"
        :node="node"
        :telemetry="nodesStore.latest[node.id]"
        :index="index"
      />
    </div>

    <NodeTable v-else :nodes="filteredNodes" />

    <AddNodeModal v-model:open="addOpen" />
  </div>
</template>
