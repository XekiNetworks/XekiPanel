<script setup lang="ts">
import type { FileEntry, FileListResult, FileMeta } from '@xekipanel/protocol';
import { computed, defineAsyncComponent, onMounted, reactive, ref, watch, watchEffect } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { api } from '@/api';
import FileActionModal from '@/components/FileActionModal.vue';
import FileBatchModal from '@/components/FileBatchModal.vue';
import FileTree from '@/components/FileTree.vue';
import TrashModal from '@/components/TrashModal.vue';
import UploadModal from '@/components/UploadModal.vue';
import { useAuthStore } from '@/stores/auth';
import { useNodesStore } from '@/stores/nodes';
import {
  fileIsArchive,
  type FileActionState,
  type FileActionType,
  type FileBatchActionType,
} from '@/utils/file-actions';
import { formatBytes, formatDateTime } from '@/utils/format';
import {
  archiveSuffix,
  basenameRemotePath,
  dirnameRemotePath,
  isArchiveName,
  joinRemotePath,
  pathBreadcrumbs,
  rootEntry,
} from '@/utils/remotePath';

const FileEditorModal = defineAsyncComponent(() => import('@/components/FileEditorModal.vue'));

const route = useRoute();
const router = useRouter();
const auth = useAuthStore();
const nodesStore = useNodesStore();

const nodeId = computed(() => String(route.params.nodeId ?? ''));
const node = computed(() => nodesStore.nodeById(nodeId.value));
const online = computed(() => node.value?.status === 'online');

const meta = ref<FileMeta | null>(null);
const currentPath = ref('');
const listing = ref<FileListResult | null>(null);
const loading = ref(false);
const listError = ref('');
const pageError = ref('');
let listSeq = 0;

const treeChildren = reactive<Record<string, FileEntry[]>>({});
const treeErrors = reactive<Record<string, string>>({});
const treeExpanded = reactive(new Set<string>());
const treeLoading = reactive(new Set<string>());

const actionState = ref<FileActionState | null>(null);
const actionOpen = computed({
  get: () => actionState.value !== null,
  set: (value: boolean) => {
    if (!value) actionState.value = null;
  },
});
const uploadOpen = ref(false);
const trashOpen = ref(false);
const editorOpen = ref(false);
const editorEntry = ref<FileEntry | null>(null);

const selectedPaths = ref<string[]>([]);
const selectAllCheckbox = ref<HTMLInputElement | null>(null);
const batchAction = ref<FileBatchActionType | null>(null);
const batchModalOpen = computed({
  get: () => batchAction.value !== null,
  set: (value: boolean) => {
    if (!value) batchAction.value = null;
  },
});
const batchDownloading = ref(false);

const entries = computed(() => listing.value?.entries ?? []);
const crumbs = computed(() => (meta.value ? pathBreadcrumbs(meta.value.root, currentPath.value || meta.value.root) : []));
const treeRoot = computed(() => (meta.value ? rootEntry(meta.value.root) : null));
const parentPath = computed(() => {
  if (crumbs.value.length <= 1) return null;
  return crumbs.value[crumbs.value.length - 2]?.path ?? null;
});
const canOperate = computed(() => Boolean(meta.value && online.value && nodesStore.realtimeConnected));
const canSelect = computed(() => canOperate.value && auth.canWrite);
const batchEntries = computed(() => entries.value.filter((entry) => selectedPaths.value.includes(entry.path)));
const allSelected = computed(() => entries.value.length > 0 && batchEntries.value.length === entries.value.length);
const someSelected = computed(() => batchEntries.value.length > 0 && !allSelected.value);
const allSelectedFiles = computed(() => batchEntries.value.length > 0 && batchEntries.value.every((entry) => entry.type === 'file'));
const canBatchOperate = computed(() => canSelect.value && !batchDownloading.value);

watchEffect(() => {
  if (selectAllCheckbox.value) selectAllCheckbox.value.indeterminate = someSelected.value;
});

function isSelected(entry: FileEntry): boolean {
  return selectedPaths.value.includes(entry.path);
}

function toggleSelected(path: string) {
  if (!canSelect.value) return;
  const index = selectedPaths.value.indexOf(path);
  if (index >= 0) selectedPaths.value.splice(index, 1);
  else selectedPaths.value.push(path);
}

function toggleSelectAll() {
  if (!canSelect.value) return;
  if (allSelected.value) selectedPaths.value = [];
  else selectedPaths.value = entries.value.map((entry) => entry.path);
}

function clearSelection() {
  selectedPaths.value = [];
}

function openBatchAction(action: FileBatchActionType) {
  if (!canBatchOperate.value || batchEntries.value.length === 0) return;
  pageError.value = '';
  batchAction.value = action;
}

async function downloadSelected() {
  if (!canBatchOperate.value || batchEntries.value.length === 0) return;
  if (!allSelectedFiles.value) {
    pageError.value = '仅支持批量下载普通文件';
    return;
  }
  pageError.value = '';
  batchDownloading.value = true;
  const failures: string[] = [];
  try {
    for (const entry of batchEntries.value) {
      try {
        const ticket = await api.createDownloadTicket(nodeId.value, entry.path);
        const anchor = document.createElement('a');
        anchor.href = ticket.url;
        anchor.rel = 'noopener';
        anchor.download = entry.name;
        document.body.appendChild(anchor);
        anchor.click();
        anchor.remove();
        await new Promise((resolve) => window.setTimeout(resolve, 200));
      } catch (error) {
        failures.push(`${entry.name}: ${error instanceof Error ? error.message : '下载失败'}`);
      }
    }
  } finally {
    batchDownloading.value = false;
  }
  if (failures.length > 0) {
    pageError.value = `部分文件下载失败：${failures.join('；')}`;
  }
}

function onBatchDone() {
  void refreshCurrent();
}

const createMenuItems = computed(() => [
  [
    { label: '新建文件夹', icon: 'i-lucide-folder-plus', onSelect: () => openAction({ type: 'mkdir' }) },
    { label: '新建文件', icon: 'i-lucide-file-plus', onSelect: () => openAction({ type: 'newfile' }) },
  ],
]);

function openAction(action: FileActionState) {
  if (!canOperate.value) return;
  pageError.value = '';
  actionState.value = action;
}

function openActionFor(entry: FileEntry, type: FileActionType) {
  openAction({ type, entry });
}

function entryIcon(entry: FileEntry): string {
  if (entry.type === 'dir') return 'i-lucide-folder';
  if (entry.type === 'symlink') return 'i-lucide-link-2';
  const suffix = archiveSuffix(entry.name);
  if (suffix) return 'i-lucide-archive';
  const lower = entry.name.toLowerCase();
  const ext = lower.includes('.') ? lower.slice(lower.lastIndexOf('.') + 1) : '';
  if (['sh', 'bash', 'zsh', 'py', 'js', 'ts', 'go', 'rs', 'java', 'php', 'rb', 'lua', 'c', 'cpp', 'h', 'json', 'yaml', 'yml', 'toml', 'ini', 'conf', 'xml', 'html', 'css', 'vue', 'sql'].includes(ext)) {
    return 'i-lucide-file-code';
  }
  if (['txt', 'md', 'log', 'csv', 'env', 'service', 'rules'].includes(ext) || lower.startsWith('dockerfile')) {
    return 'i-lucide-file-text';
  }
  return 'i-lucide-file';
}

async function loadList(path: string) {
  const id = nodeId.value;
  const seq = ++listSeq;
  loading.value = true;
  listError.value = '';
  try {
    const result = await api.listFiles(id, path);
    if (seq !== listSeq || id !== nodeId.value) return;
    listing.value = result;
    currentPath.value = result.path;
    const exists = new Set(result.entries.map((entry) => entry.path));
    selectedPaths.value = selectedPaths.value.filter((path) => exists.has(path));
  } catch (error) {
    if (seq !== listSeq) return;
    listing.value = null;
    listError.value = error instanceof Error ? error.message : '目录加载失败';
  } finally {
    if (seq === listSeq) loading.value = false;
  }
}

async function loadTreeDir(path: string, force = false) {
  if (!meta.value || !nodeId.value) return;
  if (!force && treeChildren[path]) return;
  if (treeLoading.has(path)) return;
  const id = nodeId.value;
  treeLoading.add(path);
  delete treeErrors[path];
  try {
    const result = await api.listFiles(id, path);
    if (id !== nodeId.value) return;
    treeChildren[path] = result.entries.filter((entry) => entry.type === 'dir');
  } catch (error) {
    treeErrors[path] = error instanceof Error ? error.message : '加载失败';
  } finally {
    treeLoading.delete(path);
  }
}

function toggleTree(path: string) {
  if (treeExpanded.has(path)) {
    treeExpanded.delete(path);
    return;
  }
  treeExpanded.add(path);
  void loadTreeDir(path);
}

async function expandTo(path: string) {
  if (!meta.value) return;
  const chain = pathBreadcrumbs(meta.value.root, path);
  for (const crumb of chain.slice(0, -1)) {
    treeExpanded.add(crumb.path);
    await loadTreeDir(crumb.path);
  }
  if (treeExpanded.has(path)) {
    delete treeChildren[path];
    await loadTreeDir(path);
  }
}

async function navigate(path: string) {
  if (!meta.value) return;
  const target = path || meta.value.root;
  if (!target.startsWith(meta.value.root)) return;
  currentPath.value = target;
  pageError.value = '';
  selectedPaths.value = [];
  batchAction.value = null;
  listing.value = null;
  void router.replace({ query: { ...route.query, path: target === meta.value.root ? undefined : target } });
  await loadList(target);
  void expandTo(currentPath.value);
}

async function refreshTreeVisible() {
  const expanded = [...treeExpanded];
  for (const path of expanded) delete treeChildren[path];
  await Promise.allSettled(expanded.map((path) => loadTreeDir(path, true)));
}

async function refreshCurrent() {
  if (!meta.value || !online.value) return;
  await Promise.allSettled([loadList(currentPath.value), refreshTreeVisible()]);
}

async function initForNode() {
  listSeq += 1;
  meta.value = null;
  listing.value = null;
  currentPath.value = '';
  loading.value = false;
  listError.value = '';
  pageError.value = '';
  for (const key of Object.keys(treeChildren)) delete treeChildren[key];
  for (const key of Object.keys(treeErrors)) delete treeErrors[key];
  treeExpanded.clear();
  treeLoading.clear();
  actionState.value = null;
  uploadOpen.value = false;
  trashOpen.value = false;
  editorOpen.value = false;
  editorEntry.value = null;
  selectedPaths.value = [];
  batchAction.value = null;
  batchDownloading.value = false;
  if (!nodeId.value) return;
  loading.value = true;
  try {
    const result = await api.getFilesMeta(nodeId.value);
    if (nodeId.value === '' || result.root === undefined) return;
    meta.value = result;
    const requested = typeof route.query.path === 'string' ? route.query.path : '';
    const initial = requested && requested.startsWith(result.root) ? requested : result.root;
    await navigate(initial);
  } catch (error) {
    listError.value = error instanceof Error ? error.message : '节点文件服务不可用';
    loading.value = false;
  }
}

function activateEntry(entry: FileEntry) {
  if (entry.type === 'dir') {
    void navigate(entry.path);
    return;
  }
  openEditor(entry);
}

function openEditor(entry: FileEntry) {
  if (!canOperate.value) return;
  editorEntry.value = entry;
  editorOpen.value = true;
}

function onEditorOpen(value: boolean) {
  editorOpen.value = value;
  if (!value) editorEntry.value = null;
}

async function onEditorSaved() {
  await refreshCurrent();
}

async function onMutationDone() {
  await refreshCurrent();
}

async function downloadEntry(entry: FileEntry) {
  pageError.value = '';
  try {
    const ticket = await api.createDownloadTicket(nodeId.value, entry.path);
    const anchor = document.createElement('a');
    anchor.href = ticket.url;
    anchor.rel = 'noopener';
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
  } catch (error) {
    pageError.value = error instanceof Error ? error.message : '下载失败';
  }
}

function rowMenuItems(entry: FileEntry): Array<Array<Record<string, unknown>>> {
  const fileActions: Array<Record<string, unknown>> = [];
  if (entry.type === 'dir') {
    fileActions.push({ label: '打开', icon: 'i-lucide-folder-open', onSelect: () => void navigate(entry.path) });
  } else {
    fileActions.push({ label: '编辑', icon: 'i-lucide-pencil', onSelect: () => openEditor(entry) });
    if (entry.type === 'file') {
      fileActions.push({ label: '下载', icon: 'i-lucide-download', onSelect: () => void downloadEntry(entry) });
    }
  }
  fileActions.push({ label: '重命名', icon: 'i-lucide-pencil', onSelect: () => openActionFor(entry, 'rename') });

  const archiveActions: Array<Record<string, unknown>> = [
    { label: '压缩…', icon: 'i-lucide-archive', onSelect: () => openActionFor(entry, 'compress') },
  ];
  if (fileIsArchive(entry)) {
    archiveActions.push({ label: '解压…', icon: 'i-lucide-folder-open', onSelect: () => openActionFor(entry, 'extract') });
  }

  const attributeActions: Array<Record<string, unknown>> = [
    { label: '修改权限…', icon: 'i-lucide-shield', onSelect: () => openActionFor(entry, 'chmod') },
    { label: '修改所有者…', icon: 'i-lucide-user', onSelect: () => openActionFor(entry, 'chown') },
  ];

  return [
    fileActions,
    archiveActions,
    attributeActions,
    [{ label: '移入回收站', icon: 'i-lucide-trash-2', onSelect: () => openActionFor(entry, 'delete') }],
  ];
}

async function recheckNode() {
  try {
    await nodesStore.fetchNodes();
    if (online.value) await initForNode();
  } catch {
    // A following realtime snapshot or manual retry will refresh the status.
  }
}

watch(nodeId, () => {
  void initForNode();
});

watch(online, (isOnline, wasOnline) => {
  if (isOnline && wasOnline === false && (!meta.value || listError.value)) void initForNode();
});

onMounted(() => {
  void initForNode();
});
</script>

<template>
  <div class="flex h-full min-h-0 flex-col px-4 py-4 sm:px-6">
    <div class="mb-3 flex flex-wrap items-center gap-2">
      <h1 class="page-title">文件</h1>
      <span class="hidden items-center gap-1.5 sm:inline-flex">
        <span class="status-dot" :data-online="online" />
        <span class="font-mono text-[11px] text-[var(--app-text-3)]">{{ node?.name ?? '--' }}</span>
      </span>
      <div class="ml-auto flex items-center gap-1.5">
        <UButton color="neutral" variant="outline" square icon="i-lucide-refresh-cw" :loading="loading" :disabled="!canOperate" aria-label="刷新" @click="refreshCurrent" />
        <UButton color="neutral" variant="outline" icon="i-lucide-trash-2" :disabled="!online" @click="trashOpen = true">回收站</UButton>
        <UButton color="neutral" variant="outline" icon="i-lucide-upload" :disabled="!canOperate" @click="uploadOpen = true">上传</UButton>
        <UDropdownMenu :items="createMenuItems">
          <UButton color="primary" icon="i-lucide-plus" :disabled="!canOperate">新建</UButton>
        </UDropdownMenu>
      </div>
    </div>

    <div class="panel flex min-h-0 flex-1 overflow-hidden">
      <aside v-if="treeRoot" class="hidden w-[224px] shrink-0 flex-col border-r border-[var(--app-line)] md:flex">
        <div class="flex h-9 shrink-0 items-center border-b border-[var(--app-line)] px-3">
          <span class="text-[11px] font-medium text-[var(--app-text-3)]">目录</span>
        </div>
        <div class="min-h-0 flex-1 overflow-y-auto px-1.5 py-2">
          <FileTree
            :node-id="nodeId"
            :entry="treeRoot"
            :depth="0"
            :children-map="treeChildren"
            :expanded="treeExpanded"
            :loading="treeLoading"
            :errors="treeErrors"
            :active-path="currentPath"
            @toggle="toggleTree"
            @select="(path) => online && navigate(path)"
          />
        </div>
      </aside>

      <section class="flex min-w-0 flex-1 flex-col">
        <div class="flex h-10 shrink-0 items-center gap-1 border-b border-[var(--app-line)] px-2.5">
          <UButton
            color="neutral"
            variant="ghost"
            square
            size="xs"
            icon="i-lucide-arrow-up"
            aria-label="上级目录"
            :disabled="!parentPath || !online"
            @click="parentPath && navigate(parentPath)"
          />
          <div class="ml-1 flex min-w-0 flex-1 items-center gap-0.5 overflow-x-auto py-1">
            <template v-for="(crumb, index) in crumbs" :key="crumb.path">
              <UIcon v-if="index > 0" name="i-lucide-chevron-right" class="size-3 shrink-0 text-[var(--app-text-3)]" />
              <button
                type="button"
                class="h-6 max-w-[180px] shrink-0 truncate rounded-[4px] px-1.5 font-mono text-[11px] transition-colors duration-150"
                :class="
                  index === crumbs.length - 1
                    ? 'bg-[var(--app-panel-2)] text-[var(--app-text)]'
                    : 'text-[var(--app-text-2)] hover:bg-[var(--app-panel-2)] hover:text-[var(--app-text)]'
                "
                :title="crumb.path"
                @click="navigate(crumb.path)"
              >
                {{ crumb.name }}
              </button>
            </template>
          </div>
          <span class="hidden shrink-0 font-mono text-[10.5px] text-[var(--app-text-3)] lg:inline">{{ entries.length }} 项</span>
        </div>

        <div
          v-if="batchEntries.length > 0"
          class="flex min-h-10 shrink-0 flex-wrap items-center gap-2 border-b border-[var(--app-line)] bg-[var(--app-panel-2)] px-3 py-1.5"
        >
          <span class="text-[12px] text-[var(--app-text)]">
            已选 <span class="font-mono">{{ batchEntries.length }}</span> 项
          </span>
          <div class="ml-auto flex flex-wrap items-center gap-1.5">
            <UButton
              color="neutral"
              variant="outline"
              size="xs"
              icon="i-lucide-download"
              :loading="batchDownloading"
              :disabled="!canBatchOperate || !allSelectedFiles"
              :title="allSelectedFiles ? undefined : '仅支持批量下载普通文件'"
              @click="downloadSelected"
            >
              下载
            </UButton>
            <UButton color="neutral" variant="outline" size="xs" icon="i-lucide-archive" :disabled="!canBatchOperate" @click="openBatchAction('compress')">压缩</UButton>
            <UButton color="neutral" variant="outline" size="xs" icon="i-lucide-shield" :disabled="!canBatchOperate" @click="openBatchAction('chmod')">权限</UButton>
            <UButton color="neutral" variant="outline" size="xs" icon="i-lucide-user" :disabled="!canBatchOperate" @click="openBatchAction('chown')">所有者</UButton>
            <UButton color="error" variant="outline" size="xs" icon="i-lucide-trash-2" :disabled="!canBatchOperate" @click="openBatchAction('delete')">移入回收站</UButton>
            <UButton color="neutral" variant="ghost" size="xs" :disabled="batchDownloading" @click="clearSelection">取消选择</UButton>
          </div>
        </div>

        <p v-if="pageError" class="flex shrink-0 items-center justify-between gap-3 border-b border-[var(--app-line)] px-3 py-2 text-[12px] text-[var(--app-danger)]">
          <span class="truncate">{{ pageError }}</span>
          <button type="button" class="shrink-0 text-[var(--app-text-3)] hover:text-[var(--app-text)]" @click="pageError = ''">关闭</button>
        </p>

        <div class="relative min-h-0 flex-1 overflow-auto">
          <div v-if="nodesStore.loaded && !node" class="flex h-full flex-col items-center justify-center gap-3 px-4">
            <UIcon name="i-lucide-server" class="size-6 text-[var(--app-text-3)]" />
            <p class="text-[13px] text-[var(--app-text-2)]">节点不存在</p>
            <UButton color="neutral" variant="outline" icon="i-lucide-arrow-left" @click="router.push({ name: 'dashboard' })">返回节点列表</UButton>
          </div>

          <div v-else-if="nodesStore.loaded && !online" class="flex h-full flex-col items-center justify-center gap-3 px-4">
            <span class="status-dot" data-online="false" />
            <p class="text-[13px] text-[var(--app-text-2)]">节点离线</p>
            <UButton color="neutral" variant="outline" icon="i-lucide-refresh-cw" @click="recheckNode">重新检测</UButton>
          </div>

          <div v-else-if="!meta && loading" class="flex h-full items-center justify-center text-[12px] text-[var(--app-text-3)]">加载中</div>

          <div v-else-if="!meta && listError" class="flex h-full flex-col items-center justify-center gap-3 px-4">
            <p class="max-w-[420px] text-center text-[12.5px] text-[var(--app-text-2)]">{{ listError }}</p>
            <UButton color="neutral" variant="outline" @click="initForNode">重试</UButton>
          </div>

          <div v-else-if="listError" class="flex h-full flex-col items-center justify-center gap-3 px-4">
            <p class="max-w-[420px] text-center text-[12.5px] text-[var(--app-text-2)]">{{ listError }}</p>
            <UButton color="neutral" variant="outline" @click="loadList(currentPath)">重试</UButton>
          </div>

          <div v-else-if="loading && entries.length === 0" class="flex h-full items-center justify-center text-[12px] text-[var(--app-text-3)]">加载中</div>

          <div v-else-if="entries.length === 0" class="flex h-full flex-col items-center justify-center gap-2 px-4">
            <UIcon name="i-lucide-folder-open" class="size-6 text-[var(--app-text-3)]" />
            <p class="text-[12.5px] text-[var(--app-text-2)]">空目录</p>
            <UButton v-if="canOperate" color="neutral" variant="outline" icon="i-lucide-upload" @click="uploadOpen = true">上传文件</UButton>
          </div>

          <table v-else class="data-table min-w-[800px] table-fixed">
            <thead>
              <tr>
                <th class="w-[36px] pl-3 pr-0">
                  <input
                    ref="selectAllCheckbox"
                    type="checkbox"
                    class="size-3.5 cursor-pointer align-middle accent-[var(--app-accent)]"
                    :checked="allSelected"
                    :disabled="!canSelect"
                    aria-label="全选当前目录"
                    @change="toggleSelectAll"
                  />
                </th>
                <th class="w-[40%]">名称</th>
                <th class="w-[92px] text-right">大小</th>
                <th class="w-[72px]">权限</th>
                <th class="w-[150px]">所有者</th>
                <th class="w-[148px]">修改时间</th>
                <th class="w-[112px]" />
              </tr>
            </thead>
            <tbody>
              <tr v-for="entry in entries" :key="entry.path" :class="isSelected(entry) ? 'row-selected' : ''">
                <td class="pl-3 pr-0">
                  <input
                    type="checkbox"
                    class="size-3.5 cursor-pointer align-middle accent-[var(--app-accent)]"
                    :checked="isSelected(entry)"
                    :disabled="!canSelect"
                    :aria-label="`选择 ${entry.name}`"
                    @change="toggleSelected(entry.path)"
                  />
                </td>
                <td class="max-w-0">
                  <button type="button" class="flex w-full items-center gap-2 text-left" :title="entry.path" @click="activateEntry(entry)">
                    <UIcon :name="entryIcon(entry)" class="size-4 shrink-0" :class="entry.type === 'dir' ? 'text-[var(--app-accent)]' : 'text-[var(--app-text-3)]'" />
                    <span class="truncate text-[12.5px] text-[var(--app-text)] hover:text-[var(--app-accent)]">{{ entry.name }}</span>
                    <UIcon v-if="entry.type === 'symlink'" name="i-lucide-link-2" class="size-3 shrink-0 text-[var(--app-text-3)]" />
                  </button>
                </td>
                <td class="text-right">
                  <span class="mono-value text-[11px] text-[var(--app-text-2)]">{{ entry.type === 'dir' ? '--' : formatBytes(entry.size) }}</span>
                </td>
                <td><span class="mono-value text-[11px] text-[var(--app-text-2)]">{{ entry.mode }}</span></td>
                <td class="truncate text-[11.5px] text-[var(--app-text-2)]">{{ entry.owner || '--' }}:{{ entry.group || '--' }}</td>
                <td><span class="mono-value text-[10.5px] text-[var(--app-text-3)]">{{ formatDateTime(entry.modifiedAt) }}</span></td>
                <td>
                  <div class="flex items-center justify-end gap-0.5">
                    <UButton
                      v-if="entry.type === 'file'"
                      color="neutral"
                      variant="ghost"
                      square
                      size="xs"
                      icon="i-lucide-download"
                      aria-label="下载"
                      :disabled="!online"
                      @click="downloadEntry(entry)"
                    />
                    <UButton
                      v-if="entry.type !== 'dir'"
                      color="neutral"
                      variant="ghost"
                      square
                      size="xs"
                      icon="i-lucide-pencil"
                      aria-label="编辑"
                      :disabled="!canOperate"
                      @click="openEditor(entry)"
                    />
                    <UDropdownMenu :items="rowMenuItems(entry)" :ui="{ content: 'min-w-44' }">
                      <UButton color="neutral" variant="ghost" square size="xs" icon="i-lucide-ellipsis" aria-label="文件操作" :disabled="!canOperate" />
                    </UDropdownMenu>
                  </div>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </section>
    </div>

    <FileBatchModal
      v-model:open="batchModalOpen"
      :node-id="nodeId"
      :current-path="currentPath"
      :action="batchAction"
      :entries="batchEntries"
      @done="onBatchDone"
    />
    <FileActionModal v-model:open="actionOpen" :node-id="nodeId" :current-path="currentPath" :action="actionState" @done="onMutationDone" />
    <UploadModal v-model:open="uploadOpen" :node-id="nodeId" :current-path="currentPath" @done="onMutationDone" />
    <TrashModal v-model:open="trashOpen" :node-id="nodeId" @changed="refreshCurrent" />
    <FileEditorModal
      v-if="editorOpen && editorEntry"
      :open="editorOpen"
      :node-id="nodeId"
      :file="editorEntry"
      @update:open="onEditorOpen"
      @saved="onEditorSaved"
    />
  </div>
</template>

<style scoped>
.row-selected td {
  background: var(--app-accent-soft);
}

.row-selected:hover td {
  background: var(--app-accent-soft);
}
</style>
