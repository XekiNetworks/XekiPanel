<script setup lang="ts">
import type { TrashEntry } from '@xekipanel/protocol';
import { computed, ref, watch } from 'vue';
import { api } from '@/api';
import { formatBytes, formatDateTime } from '@/utils/format';

const props = defineProps<{ open: boolean; nodeId: string }>();
const emit = defineEmits<{ 'update:open': [value: boolean]; changed: [] }>();

const isOpen = computed({
  get: () => props.open,
  set: (value: boolean) => emit('update:open', value),
});

const items = ref<TrashEntry[]>([]);
const loading = ref(false);
const loadError = ref('');
const actionError = ref('');
const busyId = ref<string | null>(null);
const emptying = ref(false);
const confirmEmpty = ref(false);

async function load() {
  loading.value = true;
  loadError.value = '';
  actionError.value = '';
  confirmEmpty.value = false;
  try {
    const result = await api.listTrash(props.nodeId);
    items.value = result.items;
  } catch (error) {
    loadError.value = error instanceof Error ? error.message : '回收站加载失败';
    items.value = [];
  } finally {
    loading.value = false;
  }
}

watch(
  () => props.open,
  (open) => {
    if (open) void load();
  },
);

async function restore(entry: TrashEntry) {
  if (busyId.value) return;
  busyId.value = entry.id;
  actionError.value = '';
  try {
    await api.restoreTrash(props.nodeId, entry.id, false);
    items.value = items.value.filter((item) => item.id !== entry.id);
    emit('changed');
  } catch (error) {
    actionError.value = error instanceof Error ? error.message : '还原失败';
  } finally {
    busyId.value = null;
  }
}

async function remove(entry: TrashEntry) {
  if (busyId.value) return;
  busyId.value = entry.id;
  actionError.value = '';
  try {
    await api.deleteTrash(props.nodeId, entry.id);
    items.value = items.value.filter((item) => item.id !== entry.id);
    emit('changed');
  } catch (error) {
    actionError.value = error instanceof Error ? error.message : '删除失败';
  } finally {
    busyId.value = null;
  }
}

async function emptyTrash() {
  if (!confirmEmpty.value) {
    confirmEmpty.value = true;
    return;
  }
  emptying.value = true;
  actionError.value = '';
  try {
    await api.emptyTrash(props.nodeId);
    items.value = [];
    confirmEmpty.value = false;
    emit('changed');
  } catch (error) {
    actionError.value = error instanceof Error ? error.message : '清空失败';
  } finally {
    emptying.value = false;
  }
}
</script>

<template>
  <UModal
    :open="isOpen"
    :ui="{
      content: 'max-w-[860px] overflow-hidden p-0',
      header: 'p-0',
      body: 'p-0',
      footer: 'border-t border-[var(--app-line)] px-4 py-3',
    }"
    @update:open="(value: boolean) => (isOpen = value)"
  >
    <template #header="{ close }">
      <div class="flex w-full items-center justify-between border-b border-[var(--app-line)] py-3 pl-4 pr-2">
        <div class="flex items-center gap-2">
          <h2 class="text-[14px] font-semibold text-[var(--app-text)]">回收站</h2>
          <span class="font-mono text-[11px] text-[var(--app-text-3)]">{{ items.length }} 项</span>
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
        <p v-if="actionError" class="border-b border-[var(--app-line)] px-4 py-2.5 text-[12px] text-[var(--app-danger)]">{{ actionError }}</p>
        <div class="max-h-[440px] overflow-auto">
          <div v-if="loading" class="flex items-center justify-center py-14 text-[12px] text-[var(--app-text-3)]">加载中</div>
          <div v-else-if="loadError" class="flex flex-col items-center gap-2 py-14 text-[12px] text-[var(--app-text-3)]">
            <span>{{ loadError }}</span>
            <UButton color="neutral" variant="outline" size="xs" @click="load">重试</UButton>
          </div>
          <div v-else-if="items.length === 0" class="flex flex-col items-center gap-2 py-14 text-[12px] text-[var(--app-text-3)]">
            <UIcon name="i-lucide-trash-2" class="size-5 text-[var(--app-text-3)]" />
            <span>回收站为空</span>
          </div>
          <table v-else class="data-table">
            <thead>
              <tr>
                <th>名称 / 原路径</th>
                <th class="w-[64px]">类型</th>
                <th class="w-[88px] text-right">大小</th>
                <th class="w-[142px]">删除时间</th>
                <th class="w-[148px]" />
              </tr>
            </thead>
            <tbody>
              <tr v-for="item in items" :key="item.id">
                <td class="max-w-0">
                  <p class="truncate text-[12px] font-medium text-[var(--app-text)]">{{ item.name }}</p>
                  <p class="truncate font-mono text-[10.5px] text-[var(--app-text-3)]" :title="item.originalPath">{{ item.originalPath }}</p>
                </td>
                <td class="font-mono text-[10.5px] text-[var(--app-text-3)]">{{ item.type === 'dir' ? 'DIR' : item.type === 'symlink' ? 'LINK' : 'FILE' }}</td>
                <td class="mono-value text-right text-[11px]">{{ item.type === 'dir' ? '--' : formatBytes(item.size) }}</td>
                <td class="mono-value text-[10.5px] text-[var(--app-text-3)]">{{ formatDateTime(item.deletedAt) }}</td>
                <td class="text-right">
                  <div class="flex items-center justify-end gap-1">
                    <UButton color="primary" variant="ghost" size="xs" :loading="busyId === item.id" @click="restore(item)">还原</UButton>
                    <UButton color="error" variant="ghost" size="xs" :disabled="Boolean(busyId)" @click="remove(item)">彻底删除</UButton>
                  </div>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>
    </template>

    <template #footer>
      <div class="flex w-full items-center justify-between gap-2">
        <UButton
          color="error"
          variant="outline"
          icon="i-lucide-trash-2"
          :disabled="items.length === 0 || Boolean(busyId)"
          :loading="emptying"
          @click="emptyTrash"
        >
          {{ confirmEmpty ? '确认清空' : '清空回收站' }}
        </UButton>
        <div class="flex items-center gap-2">
          <UButton v-if="confirmEmpty" color="neutral" variant="ghost" @click="confirmEmpty = false">取消</UButton>
          <UButton color="neutral" variant="outline" @click="isOpen = false">关闭</UButton>
        </div>
      </div>
    </template>
  </UModal>
</template>
