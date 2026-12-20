<script setup lang="ts">
import { DATABASE_ENGINE_LABELS, type DatabaseInstanceView } from '@xekipanel/protocol';
import { computed, onMounted, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { api } from '@/api';
import DatabaseInstanceModal from '@/components/DatabaseInstanceModal.vue';
import DatabaseManageModal from '@/components/DatabaseManageModal.vue';
import { useNodesStore } from '@/stores/nodes';

const route = useRoute();
const router = useRouter();
const nodesStore = useNodesStore();

const nodeId = computed(() => String(route.params.nodeId ?? ''));
const node = computed(() => nodesStore.nodeById(nodeId.value));
const online = computed(() => node.value?.status === 'online');

const instances = ref<DatabaseInstanceView[]>([]);
const loading = ref(false);
const loadError = ref('');
const pageError = ref('');
const actionBusyId = ref<string | null>(null);

const createModalOpen = ref(false);
const createMode = ref<'docker' | 'external'>('docker');
const manageOpen = ref(false);
const manageTargetId = ref<string | null>(null);
const manageTarget = computed(() => instances.value.find((item) => item.id === manageTargetId.value) ?? null);

const deleteTarget = ref<DatabaseInstanceView | null>(null);
const removeVolume = ref(false);
const deleting = ref(false);
const deleteError = ref('');
const deleteOpen = computed({
  get: () => deleteTarget.value !== null,
  set: (value: boolean) => {
    if (!value && !deleting.value) {
      deleteTarget.value = null;
      deleteError.value = '';
    }
  },
});

let seq = 0;

function errorText(error: unknown, fallback: string): string {
  return error instanceof Error ? error.message : fallback;
}

async function loadInstances(silent = false) {
  const id = nodeId.value;
  const current = ++seq;
  if (!silent) loading.value = true;
  try {
    const result = await api.listDatabaseInstances(id);
    if (current !== seq || id !== nodeId.value) return;
    instances.value = result.instances;
    loadError.value = '';
  } catch (error) {
    if (current !== seq) return;
    loadError.value = errorText(error, '数据库实例加载失败');
  } finally {
    if (current === seq) loading.value = false;
  }
}

function openCreate(mode: 'docker' | 'external') {
  createMode.value = mode;
  createModalOpen.value = true;
}

async function onCreated() {
  await loadInstances(false);
}

function openManage(instance: DatabaseInstanceView) {
  manageTargetId.value = instance.id;
  manageOpen.value = true;
}

async function runAction(instance: DatabaseInstanceView, action: 'start' | 'stop' | 'restart') {
  if (actionBusyId.value) return;
  pageError.value = '';
  actionBusyId.value = instance.id;
  try {
    await api.databaseInstanceAction(instance.id, action);
    await loadInstances(true);
  } catch (error) {
    pageError.value = errorText(error, '实例操作失败');
  } finally {
    actionBusyId.value = null;
  }
}

function askDelete(instance: DatabaseInstanceView) {
  deleteError.value = '';
  removeVolume.value = false;
  deleteTarget.value = instance;
}

async function confirmDelete() {
  const target = deleteTarget.value;
  if (!target || deleting.value) return;
  deleting.value = true;
  deleteError.value = '';
  try {
    await api.deleteDatabaseInstance(target.id, target.kind === 'docker' && removeVolume.value);
    if (manageTargetId.value === target.id) {
      manageOpen.value = false;
      manageTargetId.value = null;
    }
    deleteTarget.value = null;
    await loadInstances(true);
  } catch (error) {
    deleteError.value = errorText(error, '删除数据库实例失败');
  } finally {
    deleting.value = false;
  }
}

function instanceMenu(instance: DatabaseInstanceView) {
  const items: Array<Array<{ label: string; icon: string; onSelect: () => void }>> = [];
  if (instance.kind === 'docker') {
    items.push([
      { label: '启动', icon: 'i-lucide-play', onSelect: () => void runAction(instance, 'start') },
      { label: '停止', icon: 'i-lucide-square', onSelect: () => void runAction(instance, 'stop') },
      { label: '重启', icon: 'i-lucide-rotate-cw', onSelect: () => void runAction(instance, 'restart') },
    ]);
  }
  items.push([{ label: '删除', icon: 'i-lucide-trash-2', onSelect: () => askDelete(instance) }]);
  return items;
}

function connectionLabel(instance: DatabaseInstanceView): string {
  const user = instance.username ? `${instance.username}@` : '';
  return `${user}${instance.host}:${instance.port}`;
}

function resetForNode() {
  seq += 1;
  instances.value = [];
  loadError.value = '';
  pageError.value = '';
  createModalOpen.value = false;
  manageOpen.value = false;
  manageTargetId.value = null;
  deleteTarget.value = null;
}

watch(nodeId, () => {
  resetForNode();
  void loadInstances(false);
});

onMounted(() => {
  void loadInstances(false);
});
</script>

<template>
  <div class="mx-auto max-w-[1680px] px-4 py-5 sm:px-6">
    <div class="mb-4 flex flex-wrap items-center gap-2">
      <h1 class="page-title">数据库</h1>
      <span class="hidden items-center gap-1.5 sm:inline-flex">
        <span class="status-dot" :data-online="online" />
        <span class="font-mono text-[11px] text-[var(--app-text-3)]">{{ node?.name ?? '--' }}</span>
      </span>
      <div class="ml-auto flex items-center gap-1.5">
        <UTooltip text="刷新">
          <UButton color="neutral" variant="outline" square icon="i-lucide-refresh-cw" :loading="loading" :disabled="!node" aria-label="刷新" @click="loadInstances(false)" />
        </UTooltip>
        <UButton color="neutral" variant="outline" icon="i-lucide-link" :disabled="!node" @click="openCreate('external')">接入已有</UButton>
        <UButton color="primary" icon="i-lucide-plus" :disabled="!node || !online" @click="openCreate('docker')">创建实例</UButton>
      </div>
    </div>

    <p v-if="pageError" class="mb-3 flex items-start justify-between gap-3 rounded-[4px] border border-[var(--app-line)] bg-[var(--app-panel)] px-3 py-2 text-[12px] text-[var(--app-danger)]">
      <span class="break-words">{{ pageError }}</span>
      <button type="button" class="shrink-0 text-[var(--app-text-3)] hover:text-[var(--app-text)]" @click="pageError = ''">关闭</button>
    </p>

    <div v-if="nodesStore.loaded && !node" class="panel flex flex-col items-center justify-center gap-3 py-20">
      <UIcon name="i-lucide-server" class="size-6 text-[var(--app-text-3)]" />
      <p class="text-[13px] text-[var(--app-text-2)]">节点不存在</p>
      <UButton color="neutral" variant="outline" icon="i-lucide-arrow-left" @click="router.push({ name: 'dashboard' })">返回节点列表</UButton>
    </div>

    <section v-else class="panel overflow-hidden">
      <div class="flex h-11 items-center gap-2 border-b border-[var(--app-line)] px-3.5">
        <h2 class="section-title">数据库实例</h2>
        <span class="font-mono text-[10.5px] text-[var(--app-text-3)]">{{ instances.length }}</span>
        <span v-if="node && !online" class="ml-auto font-mono text-[10.5px] text-[var(--app-text-3)]">节点离线</span>
      </div>

      <div v-if="loading && instances.length === 0" class="flex items-center justify-center py-20 text-[12px] text-[var(--app-text-3)]">加载中</div>
      <div v-else-if="loadError && instances.length === 0" class="flex flex-col items-center justify-center gap-3 py-20">
        <p class="max-w-[420px] text-center text-[12.5px] text-[var(--app-text-2)]">{{ loadError }}</p>
        <UButton color="neutral" variant="outline" @click="loadInstances(false)">重试</UButton>
      </div>
      <div v-else-if="instances.length === 0" class="flex flex-col items-center justify-center gap-3 py-20">
        <UIcon name="i-lucide-database" class="size-6 text-[var(--app-text-3)]" />
        <p class="text-[13px] text-[var(--app-text-2)]">暂无数据库实例</p>
        <UButton color="primary" icon="i-lucide-plus" :disabled="!node || !online" @click="openCreate('docker')">创建实例</UButton>
      </div>
      <div v-else class="overflow-x-auto">
        <table class="data-table min-w-[820px]">
          <thead>
            <tr>
              <th>实例</th>
              <th>引擎</th>
              <th>类型</th>
              <th>连接</th>
              <th class="w-[148px] text-right">操作</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="instance in instances" :key="instance.id">
              <td>
                <span class="text-[12.5px] font-medium text-[var(--app-text)]">{{ instance.name }}</span>
              </td>
              <td>
                <span class="chip">{{ DATABASE_ENGINE_LABELS[instance.engine] }}</span>
              </td>
              <td>
                <span v-if="instance.kind === 'docker'" class="chip font-mono">{{ instance.containerName ?? 'docker' }}</span>
                <span v-else class="chip">外部</span>
              </td>
              <td>
                <span class="font-mono text-[11px] text-[var(--app-text-2)]">{{ connectionLabel(instance) }}</span>
              </td>
              <td>
                <div class="flex items-center justify-end gap-1">
                  <UButton
                    color="neutral"
                    variant="outline"
                    size="xs"
                    icon="i-lucide-settings-2"
                    :disabled="!online"
                    @click="openManage(instance)"
                  >
                    管理
                  </UButton>
                  <UDropdownMenu :items="instanceMenu(instance)" :ui="{ content: 'min-w-32' }">
                    <UButton
                      color="neutral"
                      variant="ghost"
                      square
                      size="xs"
                      icon="i-lucide-ellipsis-vertical"
                      :loading="actionBusyId === instance.id"
                      :aria-label="`实例操作 ${instance.name}`"
                    />
                  </UDropdownMenu>
                </div>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </section>

    <DatabaseInstanceModal v-model:open="createModalOpen" :node-id="nodeId" :mode="createMode" @done="onCreated" />
    <DatabaseManageModal v-model:open="manageOpen" :node-id="nodeId" :instance="manageTarget" />

    <UModal
      v-model:open="deleteOpen"
      :ui="{
        content: 'w-[92vw] max-w-[420px] p-0',
        header: 'p-0',
        body: 'p-0',
        footer: 'border-t border-[var(--app-line)] px-4 py-3',
      }"
    >
      <template #header="{ close }">
        <div class="flex w-full items-center justify-between border-b border-[var(--app-line)] py-3 pl-4 pr-2">
          <h2 class="text-[14px] font-semibold text-[var(--app-text)]">删除数据库实例</h2>
          <UButton color="neutral" variant="ghost" square size="sm" icon="i-lucide-x" aria-label="关闭" :disabled="deleting" @click="close" />
        </div>
      </template>
      <template #body>
        <div class="space-y-3 px-4 py-4">
          <p class="break-words text-[12.5px] text-[var(--app-text-2)]">
            {{ deleteTarget?.kind === 'docker' ? `将停止并删除容器 ${deleteTarget?.containerName ?? ''}。` : `将移除连接记录 ${deleteTarget?.name ?? ''}，不会影响实际数据库。` }}
          </p>
          <label v-if="deleteTarget?.kind === 'docker'" class="flex items-center gap-2 text-[12.5px] text-[var(--app-text-2)]">
            <input v-model="removeVolume" type="checkbox" class="accent-[var(--app-danger)]" :disabled="deleting" />
            同时删除数据卷
          </label>
          <p v-if="deleteError" class="break-words rounded-[4px] border border-[var(--app-line)] bg-[var(--app-danger-soft)] px-3 py-2 font-mono text-[11px] text-[var(--app-danger)]">{{ deleteError }}</p>
        </div>
      </template>
      <template #footer>
        <div class="flex w-full items-center justify-end gap-2">
          <UButton color="neutral" variant="ghost" :disabled="deleting" @click="deleteOpen = false">取消</UButton>
          <UButton color="error" icon="i-lucide-trash-2" :loading="deleting" @click="confirmDelete">删除</UButton>
        </div>
      </template>
    </UModal>
  </div>
</template>
