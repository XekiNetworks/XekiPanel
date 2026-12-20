<script setup lang="ts">
import type { BackupRecord, BackupRepository, BackupRepositoryInput } from '@xekipanel/protocol';
import { computed, onMounted, reactive, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { api } from '@/api';
import ToggleSwitch from '@/components/ToggleSwitch.vue';
import { useAuthStore } from '@/stores/auth';
import { useNodesStore } from '@/stores/nodes';
import { formatBytes, formatDateTime } from '@/utils/format';

const route = useRoute();
const router = useRouter();
const auth = useAuthStore();
const nodesStore = useNodesStore();

const routeNodeId = computed(() => (typeof route.params.nodeId === 'string' ? route.params.nodeId : ''));
const contextNode = computed(() => (routeNodeId.value ? nodesStore.nodeById(routeNodeId.value) : undefined));
const canWrite = computed(() => auth.canWrite);

const repositories = ref<BackupRepository[]>([]);
const selectedRepoId = ref<string | null>(null);
const records = ref<BackupRecord[]>([]);
const loading = ref(false);
const loadError = ref('');
const recordsLoading = ref(false);
const recordsError = ref('');
const pageError = ref('');
const notice = ref('');
const testingRepoId = ref<string | null>(null);
const downloadingId = ref<string | null>(null);

let recordsSeq = 0;

const selectedRepo = computed(() => repositories.value.find((item) => item.id === selectedRepoId.value) ?? null);
const visibleRecords = computed(() =>
  routeNodeId.value ? records.value.filter((record) => record.nodeId === routeNodeId.value) : records.value,
);

const repoModalOpen = ref(false);
const editingRepo = ref<BackupRepository | null>(null);
const repoSaving = ref(false);
const repoError = ref('');
const repoForm = reactive({
  name: '',
  endpoint: '',
  region: 'us-east-1',
  bucket: '',
  prefix: '',
  accessKeyId: '',
  secretKey: '',
  forcePathStyle: true,
});

const backupModalOpen = ref(false);
const backupSaving = ref(false);
const backupError = ref('');
const backupForm = reactive({ nodeId: '', path: '', name: '' });

const deleteTarget = ref<{ kind: 'repo' | 'backup'; id: string; name: string } | null>(null);
const deleting = ref(false);
const deleteError = ref('');
const deleteOpen = computed({
  get: () => deleteTarget.value !== null,
  set: (value: boolean) => {
    if (!value && !deleting.value) deleteTarget.value = null;
  },
});
const deleteTitle = computed(() => (deleteTarget.value?.kind === 'repo' ? '删除存储库' : '删除备份'));

function errorText(error: unknown, fallback: string): string {
  return error instanceof Error ? error.message : fallback;
}

async function loadRecords(repoId: string | null, silent = false) {
  const seq = ++recordsSeq;
  if (!repoId) {
    records.value = [];
    recordsError.value = '';
    recordsLoading.value = false;
    return;
  }
  if (!silent) recordsLoading.value = true;
  try {
    const result = await api.listBackupRecords(repoId);
    if (seq !== recordsSeq || repoId !== selectedRepoId.value) return;
    records.value = result.records;
    recordsError.value = '';
  } catch (error) {
    if (seq !== recordsSeq || repoId !== selectedRepoId.value) return;
    recordsError.value = errorText(error, '备份记录加载失败');
  } finally {
    if (seq === recordsSeq) recordsLoading.value = false;
  }
}

async function loadRepositories(silent = false) {
  if (!silent) loading.value = true;
  try {
    const result = await api.listBackupRepositories();
    repositories.value = result.repositories;
    const stillExists = result.repositories.some((item) => item.id === selectedRepoId.value);
    if (!stillExists) selectedRepoId.value = result.repositories[0]?.id ?? null;
    loadError.value = '';
    await loadRecords(selectedRepoId.value, silent);
  } catch (error) {
    if (!silent || repositories.value.length === 0) loadError.value = errorText(error, '存储库加载失败');
  } finally {
    if (!silent) loading.value = false;
  }
}

function selectRepo(repo: BackupRepository) {
  if (selectedRepoId.value === repo.id) return;
  selectedRepoId.value = repo.id;
  records.value = [];
  recordsError.value = '';
  pageError.value = '';
  notice.value = '';
  void loadRecords(repo.id, false);
}

function repoMenu(repo: BackupRepository) {
  return [
    [
      { label: '测试连接', icon: 'i-lucide-plug-zap', onSelect: () => void testRepo(repo) },
      { label: '编辑', icon: 'i-lucide-pencil', onSelect: () => openRepoEdit(repo) },
    ],
    [{ label: '删除', icon: 'i-lucide-trash-2', onSelect: () => askDelete('repo', repo.id, repo.name) }],
  ];
}

function openRepoCreate() {
  editingRepo.value = null;
  Object.assign(repoForm, {
    name: '',
    endpoint: '',
    region: 'us-east-1',
    bucket: '',
    prefix: '',
    accessKeyId: '',
    secretKey: '',
    forcePathStyle: true,
  });
  repoError.value = '';
  repoModalOpen.value = true;
}

function openRepoEdit(repo: BackupRepository) {
  editingRepo.value = repo;
  Object.assign(repoForm, {
    name: repo.name,
    endpoint: repo.endpoint,
    region: repo.region,
    bucket: repo.bucket,
    prefix: repo.prefix,
    accessKeyId: repo.accessKeyId,
    secretKey: '',
    forcePathStyle: repo.forcePathStyle,
  });
  repoError.value = '';
  repoModalOpen.value = true;
}

async function saveRepo() {
  if (repoSaving.value) return;
  repoError.value = '';
  const name = repoForm.name.trim();
  const endpoint = repoForm.endpoint.trim();
  const bucket = repoForm.bucket.trim();
  const accessKeyId = repoForm.accessKeyId.trim();
  const secretKey = repoForm.secretKey.trim();
  if (!name || !endpoint || !bucket || !accessKeyId) {
    repoError.value = '请填写名称、Endpoint、Bucket 和 Access Key ID';
    return;
  }
  if (!editingRepo.value && !secretKey) {
    repoError.value = '请填写 Secret Access Key';
    return;
  }
  if (!/^https?:\/\//i.test(endpoint)) {
    repoError.value = 'Endpoint 必须是 http(s) 地址';
    return;
  }
  const input: BackupRepositoryInput = {
    name,
    endpoint,
    region: repoForm.region.trim() || 'us-east-1',
    bucket,
    prefix: repoForm.prefix.trim(),
    accessKeyId,
    secretKey,
    forcePathStyle: repoForm.forcePathStyle,
  };
  repoSaving.value = true;
  try {
    if (editingRepo.value) {
      const result = await api.updateBackupRepository(editingRepo.value.id, input);
      notice.value = `存储库 ${result.repository.name} 已更新`;
    } else {
      const result = await api.createBackupRepository(input);
      selectedRepoId.value = result.repository.id;
      notice.value = `存储库 ${result.repository.name} 已创建`;
    }
    repoModalOpen.value = false;
    await loadRepositories(true);
  } catch (error) {
    repoError.value = errorText(error, '保存存储库失败');
  } finally {
    repoSaving.value = false;
  }
}

async function testRepo(repo: BackupRepository) {
  if (testingRepoId.value) return;
  testingRepoId.value = repo.id;
  pageError.value = '';
  notice.value = '';
  try {
    const result = await api.testBackupRepository(repo.id);
    notice.value = `${repo.name}: ${result.output}`;
  } catch (error) {
    pageError.value = errorText(error, '存储库连接测试失败');
  } finally {
    testingRepoId.value = null;
  }
}

function openCreateBackup() {
  if (!selectedRepoId.value) return;
  const contextId = routeNodeId.value && nodesStore.nodeById(routeNodeId.value) ? routeNodeId.value : '';
  backupForm.nodeId = contextId || nodesStore.nodes[0]?.id || '';
  backupForm.path = '';
  backupForm.name = '';
  backupError.value = '';
  backupModalOpen.value = true;
}

async function saveBackup() {
  if (backupSaving.value) return;
  const repo = selectedRepo.value;
  if (!repo) return;
  backupError.value = '';
  const nodeId = backupForm.nodeId;
  const path = backupForm.path.trim();
  if (!nodeId) {
    backupError.value = '请选择节点';
    return;
  }
  if (!path) {
    backupError.value = '请填写备份路径';
    return;
  }
  backupSaving.value = true;
  try {
    const result = await api.createBackup({ repositoryId: repo.id, nodeId, path, name: backupForm.name.trim() });
    backupModalOpen.value = false;
    notice.value = `${result.record.name} 已上传`;
    await loadRecords(repo.id, true);
  } catch (error) {
    backupError.value = errorText(error, '创建备份失败');
  } finally {
    backupSaving.value = false;
  }
}

async function downloadRecord(record: BackupRecord) {
  if (downloadingId.value) return;
  downloadingId.value = record.id;
  pageError.value = '';
  try {
    await api.downloadBackup(record);
  } catch (error) {
    pageError.value = errorText(error, '下载备份失败');
  } finally {
    downloadingId.value = null;
  }
}

function askDelete(kind: 'repo' | 'backup', id: string, name: string) {
  deleteError.value = '';
  deleteTarget.value = { kind, id, name };
}

async function confirmDelete() {
  const target = deleteTarget.value;
  if (!target || deleting.value) return;
  deleting.value = true;
  deleteError.value = '';
  try {
    if (target.kind === 'repo') {
      await api.deleteBackupRepository(target.id);
      deleteTarget.value = null;
      notice.value = '存储库已删除';
      await loadRepositories(true);
    } else {
      await api.deleteBackup(target.id);
      deleteTarget.value = null;
      notice.value = '备份已删除';
      await loadRecords(selectedRepoId.value, true);
    }
  } catch (error) {
    deleteError.value = errorText(error, '删除失败');
  } finally {
    deleting.value = false;
  }
}

watch(routeNodeId, () => {
  pageError.value = '';
  notice.value = '';
  backupModalOpen.value = false;
});

onMounted(() => {
  void loadRepositories(false);
});
</script>

<template>
  <div class="mx-auto max-w-[1680px] px-4 py-5 sm:px-6">
    <div class="mb-4 flex flex-wrap items-center gap-2">
      <h1 class="page-title">{{ contextNode ? '备份' : '备份存储库' }}</h1>
      <span v-if="contextNode" class="hidden items-center gap-1.5 sm:inline-flex">
        <span class="status-dot" :data-online="contextNode.status === 'online'" />
        <span class="font-mono text-[11px] text-[var(--app-text-3)]">{{ contextNode.name }}</span>
      </span>
      <div class="ml-auto flex items-center gap-1.5">
        <UTooltip text="刷新">
          <UButton color="neutral" variant="outline" square icon="i-lucide-refresh-cw" :loading="loading" aria-label="刷新" @click="loadRepositories(false)" />
        </UTooltip>
      </div>
    </div>

    <p v-if="pageError" class="mb-3 flex items-start justify-between gap-3 rounded-[4px] border border-[var(--app-line)] bg-[var(--app-panel)] px-3 py-2 text-[12px] text-[var(--app-danger)]">
      <span class="break-words">{{ pageError }}</span>
      <button type="button" class="shrink-0 text-[var(--app-text-3)] hover:text-[var(--app-text)]" @click="pageError = ''">关闭</button>
    </p>
    <p v-if="notice" class="mb-3 flex items-start justify-between gap-3 rounded-[4px] border border-[var(--app-line)] bg-[var(--app-panel)] px-3 py-2 text-[12px] text-[var(--app-accent)]">
      <span class="break-words">{{ notice }}</span>
      <button type="button" class="shrink-0 text-[var(--app-text-3)] hover:text-[var(--app-text)]" @click="notice = ''">关闭</button>
    </p>

    <div v-if="nodesStore.loaded && routeNodeId && !contextNode" class="panel flex flex-col items-center justify-center gap-3 py-20">
      <UIcon name="i-lucide-server" class="size-6 text-[var(--app-text-3)]" />
      <p class="text-[13px] text-[var(--app-text-2)]">节点不存在</p>
      <UButton color="neutral" variant="outline" icon="i-lucide-arrow-left" @click="router.push({ name: 'dashboard' })">返回节点列表</UButton>
    </div>

    <div v-else class="grid grid-cols-1 items-start gap-4 xl:grid-cols-[360px_minmax(0,1fr)]">
      <section class="panel overflow-hidden">
        <div class="flex h-11 items-center gap-2 border-b border-[var(--app-line)] px-3.5">
          <h2 class="section-title">存储库</h2>
          <span class="font-mono text-[10.5px] text-[var(--app-text-3)]">{{ repositories.length }}</span>
          <UButton
            class="ml-auto"
            color="primary"
            variant="soft"
            size="xs"
            icon="i-lucide-plus"
            :disabled="!canWrite"
            @click="openRepoCreate"
          >
            新建存储库
          </UButton>
        </div>

        <div v-if="loading && repositories.length === 0" class="flex items-center justify-center py-16 text-[12px] text-[var(--app-text-3)]">加载中</div>
        <div v-else-if="loadError && repositories.length === 0" class="flex flex-col items-center justify-center gap-3 py-16">
          <p class="max-w-[280px] text-center text-[12.5px] text-[var(--app-text-2)]">{{ loadError }}</p>
          <UButton color="neutral" variant="outline" @click="loadRepositories(false)">重试</UButton>
        </div>
        <div v-else-if="repositories.length === 0" class="flex flex-col items-center justify-center gap-3 py-16">
          <UIcon name="i-lucide-database-backup" class="size-6 text-[var(--app-text-3)]" />
          <p class="text-[13px] text-[var(--app-text-2)]">暂无存储库</p>
          <UButton v-if="canWrite" color="primary" icon="i-lucide-plus" @click="openRepoCreate">新建存储库</UButton>
        </div>
        <div v-else>
          <div
            v-for="repo in repositories"
            :key="repo.id"
            class="flex cursor-pointer items-start gap-2 border-b border-[var(--app-line)] px-3.5 py-3 transition-colors duration-150 last:border-b-0"
            :class="
              selectedRepoId === repo.id
                ? 'bg-[var(--app-panel-2)] shadow-[inset_2px_0_0_var(--app-accent)]'
                : 'hover:bg-[color-mix(in_srgb,var(--app-panel-2)_60%,transparent)]'
            "
            @click="selectRepo(repo)"
          >
            <div class="min-w-0 flex-1">
              <div class="flex items-center gap-1.5">
                <span class="truncate text-[12.5px] font-medium text-[var(--app-text)]" :title="repo.name">{{ repo.name }}</span>
                <span v-if="repo.prefix" class="chip shrink-0 max-w-[110px] truncate">{{ repo.prefix }}</span>
              </div>
              <p class="mt-1 truncate font-mono text-[10.5px] text-[var(--app-text-2)]" :title="`${repo.bucket} · ${repo.endpoint}`">
                {{ repo.bucket }} · {{ repo.endpoint }}
              </p>
              <p class="mt-0.5 truncate font-mono text-[10px] text-[var(--app-text-3)]">
                {{ repo.region }} · {{ repo.forcePathStyle ? 'path-style' : 'virtual-host' }}
              </p>
            </div>
            <div class="shrink-0" @click.stop>
              <UDropdownMenu :items="repoMenu(repo)" :ui="{ content: 'min-w-36' }">
                <UButton
                  color="neutral"
                  variant="ghost"
                  square
                  size="xs"
                  icon="i-lucide-ellipsis-vertical"
                  :loading="testingRepoId === repo.id"
                  :aria-label="`存储库操作 ${repo.name}`"
                />
              </UDropdownMenu>
            </div>
          </div>
        </div>
      </section>

      <section class="panel overflow-hidden">
        <div class="flex min-h-11 flex-wrap items-center gap-2 border-b border-[var(--app-line)] px-3.5 py-1.5">
          <h2 class="section-title">备份记录</h2>
          <span class="font-mono text-[10.5px] text-[var(--app-text-3)]">{{ visibleRecords.length }}</span>
          <span v-if="selectedRepo" class="min-w-0 max-w-[260px] truncate font-mono text-[10.5px] text-[var(--app-text-3)]" :title="selectedRepo.name">
            {{ selectedRepo.name }}
          </span>
          <div class="ml-auto flex items-center gap-1.5">
            <UTooltip text="刷新">
              <UButton
                color="neutral"
                variant="outline"
                square
                size="xs"
                icon="i-lucide-refresh-cw"
                :loading="recordsLoading"
                :disabled="!selectedRepo"
                aria-label="刷新备份记录"
                @click="loadRecords(selectedRepoId, false)"
              />
            </UTooltip>
            <UButton
              color="primary"
              size="xs"
              icon="i-lucide-cloud-upload"
              :disabled="!canWrite || !selectedRepo || nodesStore.nodes.length === 0"
              @click="openCreateBackup"
            >
              创建备份
            </UButton>
          </div>
        </div>

        <div v-if="!selectedRepo" class="flex flex-col items-center justify-center gap-3 py-20">
          <UIcon name="i-lucide-database-backup" class="size-6 text-[var(--app-text-3)]" />
          <p class="text-[13px] text-[var(--app-text-2)]">选择存储库查看备份</p>
        </div>
        <div v-else-if="recordsLoading && records.length === 0" class="flex items-center justify-center py-20 text-[12px] text-[var(--app-text-3)]">加载中</div>
        <div v-else-if="recordsError" class="flex flex-col items-center justify-center gap-3 py-20">
          <p class="max-w-[380px] text-center text-[12.5px] text-[var(--app-text-2)]">{{ recordsError }}</p>
          <UButton color="neutral" variant="outline" @click="loadRecords(selectedRepoId, false)">重试</UButton>
        </div>
        <div v-else-if="visibleRecords.length === 0" class="flex flex-col items-center justify-center gap-3 py-20">
          <UIcon name="i-lucide-archive" class="size-6 text-[var(--app-text-3)]" />
          <p class="text-[13px] text-[var(--app-text-2)]">暂无备份</p>
          <UButton
            v-if="canWrite && nodesStore.nodes.length > 0"
            color="primary"
            icon="i-lucide-cloud-upload"
            @click="openCreateBackup"
          >
            创建备份
          </UButton>
        </div>
        <div v-else class="overflow-x-auto">
          <table class="data-table min-w-[700px]">
            <thead>
              <tr>
                <th>名称</th>
                <th>节点</th>
                <th>源路径</th>
                <th>大小</th>
                <th>创建时间</th>
                <th class="w-[84px] text-right">操作</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="record in visibleRecords" :key="record.id">
                <td class="max-w-[200px]">
                  <span class="block truncate text-[12.5px] font-medium text-[var(--app-text)]" :title="record.name">{{ record.name }}</span>
                </td>
                <td class="max-w-[150px] truncate text-[11.5px] text-[var(--app-text-2)]" :title="record.nodeName">{{ record.nodeName }}</td>
                <td class="max-w-[220px] truncate font-mono text-[11px] text-[var(--app-text-2)]" :title="record.sourcePath">{{ record.sourcePath }}</td>
                <td class="whitespace-nowrap font-mono text-[11px] text-[var(--app-text-2)]">{{ formatBytes(record.size) }}</td>
                <td class="whitespace-nowrap font-mono text-[11px] text-[var(--app-text-2)]">{{ formatDateTime(record.createdAt) }}</td>
                <td>
                  <div class="flex justify-end gap-0.5">
                    <UButton
                      color="neutral"
                      variant="ghost"
                      square
                      size="xs"
                      icon="i-lucide-download"
                      :loading="downloadingId === record.id"
                      :disabled="downloadingId !== null && downloadingId !== record.id"
                      :aria-label="`下载备份 ${record.name}`"
                      @click="downloadRecord(record)"
                    />
                    <UButton
                      color="neutral"
                      variant="ghost"
                      square
                      size="xs"
                      icon="i-lucide-trash-2"
                      :disabled="!canWrite"
                      :aria-label="`删除备份 ${record.name}`"
                      @click="askDelete('backup', record.id, record.name)"
                    />
                  </div>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </section>
    </div>

    <!-- Repository modal -->
    <UModal
      v-model:open="repoModalOpen"
      :ui="{
        content: 'w-[94vw] max-w-[540px] overflow-hidden p-0',
        header: 'p-0',
        body: 'p-0',
        footer: 'border-t border-[var(--app-line)] px-4 py-3',
      }"
    >
      <template #header="{ close }">
        <div class="flex w-full items-center justify-between border-b border-[var(--app-line)] py-3 pl-4 pr-2">
          <h2 class="text-[14px] font-semibold text-[var(--app-text)]">{{ editingRepo ? '编辑存储库' : '新建存储库' }}</h2>
          <UButton color="neutral" variant="ghost" square size="sm" icon="i-lucide-x" aria-label="关闭" :disabled="repoSaving" @click="close" />
        </div>
      </template>
      <template #body>
        <div class="max-h-[66vh] space-y-3.5 overflow-y-auto px-4 py-4">
          <div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <label class="block">
              <span class="field-label mb-1.5 block">名称</span>
              <input v-model="repoForm.name" class="field-input" type="text" maxlength="60" :disabled="repoSaving" />
            </label>
            <label class="block">
              <span class="field-label mb-1.5 block">Bucket</span>
              <input v-model="repoForm.bucket" class="field-input font-mono text-[12px]" type="text" maxlength="120" :disabled="repoSaving" />
            </label>
          </div>
          <label class="block">
            <span class="field-label mb-1.5 block">Endpoint</span>
            <input v-model="repoForm.endpoint" class="field-input font-mono text-[12px]" type="url" placeholder="https://s3.example.com" :disabled="repoSaving" />
          </label>
          <div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <label class="block">
              <span class="field-label mb-1.5 block">Region</span>
              <input v-model="repoForm.region" class="field-input font-mono text-[12px]" type="text" maxlength="64" :disabled="repoSaving" />
            </label>
            <label class="block">
              <span class="field-label mb-1.5 block">前缀</span>
              <input v-model="repoForm.prefix" class="field-input font-mono text-[12px]" type="text" maxlength="200" placeholder="可选" :disabled="repoSaving" />
            </label>
          </div>
          <div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <label class="block">
              <span class="field-label mb-1.5 block">Access Key ID</span>
              <input v-model="repoForm.accessKeyId" class="field-input font-mono text-[12px]" type="text" autocomplete="off" :disabled="repoSaving" />
            </label>
            <label class="block">
              <span class="field-label mb-1.5 block">Secret Access Key</span>
              <input
                v-model="repoForm.secretKey"
                class="field-input font-mono text-[12px]"
                type="password"
                autocomplete="new-password"
                :placeholder="editingRepo ? '留空保持不变' : ''"
                :disabled="repoSaving"
              />
            </label>
          </div>
          <div class="flex items-center justify-between gap-2">
            <span class="text-[12px] text-[var(--app-text-2)]">Path-style 访问</span>
            <ToggleSwitch v-model="repoForm.forcePathStyle" :disabled="repoSaving" label="Path-style 访问" />
          </div>
          <p v-if="repoError" class="break-words rounded-[4px] border border-[var(--app-line)] bg-[var(--app-danger-soft)] px-3 py-2 font-mono text-[11px] text-[var(--app-danger)]">{{ repoError }}</p>
        </div>
      </template>
      <template #footer>
        <div class="flex w-full items-center justify-end gap-2">
          <UButton color="neutral" variant="ghost" :disabled="repoSaving" @click="repoModalOpen = false">取消</UButton>
          <UButton color="primary" icon="i-lucide-check" :loading="repoSaving" @click="saveRepo">保存</UButton>
        </div>
      </template>
    </UModal>

    <!-- Backup modal -->
    <UModal
      v-model:open="backupModalOpen"
      :ui="{
        content: 'w-[92vw] max-w-[460px] overflow-hidden p-0',
        header: 'p-0',
        body: 'p-0',
        footer: 'border-t border-[var(--app-line)] px-4 py-3',
      }"
    >
      <template #header="{ close }">
        <div class="flex w-full items-center justify-between border-b border-[var(--app-line)] py-3 pl-4 pr-2">
          <h2 class="text-[14px] font-semibold text-[var(--app-text)]">创建备份</h2>
          <UButton color="neutral" variant="ghost" square size="sm" icon="i-lucide-x" aria-label="关闭" :disabled="backupSaving" @click="close" />
        </div>
      </template>
      <template #body>
        <div class="space-y-3.5 px-4 py-4">
          <label class="block">
            <span class="field-label mb-1.5 block">存储库</span>
            <input class="field-input font-mono text-[12px] opacity-70" type="text" :value="selectedRepo?.name ?? ''" disabled />
          </label>
          <label class="block">
            <span class="field-label mb-1.5 block">节点</span>
            <select v-model="backupForm.nodeId" class="field-input text-[12px]" :disabled="backupSaving || Boolean(contextNode)">
              <option value="">{{ nodesStore.nodes.length === 0 ? '暂无节点' : '选择节点' }}</option>
              <option v-for="node in nodesStore.nodes" :key="node.id" :value="node.id">
                {{ node.name }} · {{ node.status === 'online' ? '在线' : '离线' }}
              </option>
            </select>
          </label>
          <label class="block">
            <span class="field-label mb-1.5 block">路径</span>
            <input v-model="backupForm.path" class="field-input font-mono text-[12px]" type="text" placeholder="/var/log" :disabled="backupSaving" />
          </label>
          <label class="block">
            <span class="field-label mb-1.5 block">名称</span>
            <input v-model="backupForm.name" class="field-input font-mono text-[12px]" type="text" maxlength="80" placeholder="留空自动命名" :disabled="backupSaving" />
          </label>
          <p v-if="backupError" class="break-words rounded-[4px] border border-[var(--app-line)] bg-[var(--app-danger-soft)] px-3 py-2 font-mono text-[11px] text-[var(--app-danger)]">{{ backupError }}</p>
        </div>
      </template>
      <template #footer>
        <div class="flex w-full items-center justify-end gap-2">
          <UButton color="neutral" variant="ghost" :disabled="backupSaving" @click="backupModalOpen = false">取消</UButton>
          <UButton color="primary" icon="i-lucide-cloud-upload" :loading="backupSaving" @click="saveBackup">开始备份</UButton>
        </div>
      </template>
    </UModal>

    <!-- Delete confirm -->
    <UModal
      v-model:open="deleteOpen"
      :ui="{
        content: 'w-[92vw] max-w-[420px] overflow-hidden p-0',
        header: 'p-0',
        body: 'p-0',
        footer: 'border-t border-[var(--app-line)] px-4 py-3',
      }"
    >
      <template #header="{ close }">
        <div class="flex w-full items-center justify-between border-b border-[var(--app-line)] py-3 pl-4 pr-2">
          <h2 class="text-[14px] font-semibold text-[var(--app-text)]">{{ deleteTitle }}</h2>
          <UButton color="neutral" variant="ghost" square size="sm" icon="i-lucide-x" aria-label="关闭" :disabled="deleting" @click="close" />
        </div>
      </template>
      <template #body>
        <div class="space-y-2 px-4 py-4">
          <p class="break-words text-[12.5px] text-[var(--app-text-2)]">
            {{ deleteTarget?.kind === 'repo' ? `确定删除存储库「${deleteTarget?.name}」及其备份记录？` : `确定删除备份「${deleteTarget?.name}」？` }}
          </p>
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
