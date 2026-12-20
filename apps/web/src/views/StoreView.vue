<script setup lang="ts">
import type { AppCatalogItem, InstalledApp, InstalledAppStatus } from '@xekipanel/protocol';
import { computed, onMounted, ref, watch } from 'vue';
import { useRouter } from 'vue-router';
import { api } from '@/api';
import AppInstallModal from '@/components/AppInstallModal.vue';
import { useNodesStore } from '@/stores/nodes';
import { formatDateTime } from '@/utils/format';

const router = useRouter();
const nodesStore = useNodesStore();

const catalog = ref<AppCatalogItem[]>([]);
const catalogSource = ref<'local' | 'remote'>('remote');
const catalogLoading = ref(false);
const catalogError = ref('');

const selectedNodeId = ref('');
const installed = ref<InstalledApp[]>([]);
const installedLoading = ref(false);
const installedError = ref('');
const pageError = ref('');

const category = ref('all');
const query = ref('');
const installTarget = ref<AppCatalogItem | null>(null);
const installOpen = computed({
  get: () => installTarget.value !== null,
  set: (value: boolean) => {
    if (!value) installTarget.value = null;
  },
});

const confirmingUninstall = ref<string | null>(null);
const actionBusy = ref<string | null>(null);

let catalogSeq = 0;
let installedSeq = 0;

const nodes = computed(() => nodesStore.nodes);
const selectedNode = computed(() => nodesStore.nodeById(selectedNodeId.value));
const selectedOnline = computed(() => selectedNode.value?.status === 'online');
const categories = computed(() => ['all', ...new Set(catalog.value.map((app) => app.category))]);
const filteredApps = computed(() => {
  const keyword = query.value.trim().toLowerCase();
  return catalog.value.filter((app) => {
    if (category.value !== 'all' && app.category !== category.value) return false;
    if (!keyword) return true;
    return `${app.name} ${app.id} ${app.category} ${app.description}`.toLowerCase().includes(keyword);
  });
});

function errorText(error: unknown, fallback: string): string {
  return error instanceof Error ? error.message : fallback;
}

function categoryIcon(name: string): string {
  switch (name) {
    case '监控':
      return 'i-lucide-activity';
    case '缓存':
      return 'i-lucide-zap';
    case '数据库':
      return 'i-lucide-database';
    case '效率':
      return 'i-lucide-notebook-pen';
    case '安全':
      return 'i-lucide-shield-check';
    case '工具':
      return 'i-lucide-wrench';
    default:
      return 'i-lucide-package';
  }
}

function statusLabel(status: InstalledAppStatus): string {
  switch (status) {
    case 'running':
      return '运行中';
    case 'partial':
      return '部分运行';
    case 'stopped':
      return '已停止';
    default:
      return '未知';
  }
}

function statusColor(status: InstalledAppStatus): string {
  if (status === 'running') return 'var(--app-accent)';
  if (status === 'partial') return 'var(--app-warn)';
  return 'var(--app-text-3)';
}

async function loadCatalog(force = false) {
  const seq = ++catalogSeq;
  catalogLoading.value = true;
  catalogError.value = '';
  try {
    const result = await api.getAppCatalog(force);
    if (seq !== catalogSeq) return;
    catalog.value = result.apps;
    catalogSource.value = result.source;
    if (category.value !== 'all' && !result.apps.some((app) => app.category === category.value)) category.value = 'all';
  } catch (error) {
    if (seq !== catalogSeq) return;
    catalogError.value = errorText(error, '应用列表加载失败');
  } finally {
    if (seq === catalogSeq) catalogLoading.value = false;
  }
}

async function loadInstalled(silent = false) {
  const nodeId = selectedNodeId.value;
  if (!nodeId) {
    installedSeq += 1;
    installed.value = [];
    installedError.value = '';
    installedLoading.value = false;
    return;
  }
  const seq = ++installedSeq;
  if (!silent) installedLoading.value = true;
  try {
    const result = await api.listInstalledApps(nodeId);
    if (seq !== installedSeq || nodeId !== selectedNodeId.value) return;
    installed.value = result.items;
    installedError.value = '';
  } catch (error) {
    if (seq !== installedSeq) return;
    installedError.value = errorText(error, '已安装应用加载失败');
  } finally {
    if (seq === installedSeq) installedLoading.value = false;
  }
}

function ensureSelectedNode() {
  const list = nodes.value;
  if (list.length === 0) {
    selectedNodeId.value = '';
    return;
  }
  if (list.some((item) => item.id === selectedNodeId.value)) return;
  const preferred = list.find((item) => item.status === 'online') ?? list[0];
  selectedNodeId.value = preferred?.id ?? '';
}

watch(
  () => nodesStore.nodes,
  () => {
    ensureSelectedNode();
  },
  { deep: false },
);

watch(
  () => nodesStore.loaded,
  (loaded) => {
    if (loaded) ensureSelectedNode();
  },
);

watch(selectedNodeId, (nodeId) => {
  pageError.value = '';
  confirmingUninstall.value = null;
  if (nodeId) void loadInstalled(false);
  else {
    installedSeq += 1;
    installed.value = [];
    installedError.value = '';
  }
});

function openInstall(app: AppCatalogItem) {
  if (!selectedNode.value || !selectedOnline.value) return;
  installTarget.value = app;
}

async function onInstalled() {
  await loadInstalled(true);
}

async function runAction(app: InstalledApp, action: 'up' | 'stop') {
  if (actionBusy.value) return;
  pageError.value = '';
  actionBusy.value = app.id;
  try {
    await api.appAction(app.id, action);
    await loadInstalled(true);
  } catch (error) {
    pageError.value = errorText(error, '应用操作失败');
  } finally {
    actionBusy.value = null;
  }
}

async function uninstall(app: InstalledApp) {
  if (actionBusy.value) return;
  pageError.value = '';
  actionBusy.value = app.id;
  try {
    await api.uninstallApp(app.id);
    confirmingUninstall.value = null;
    await loadInstalled(true);
  } catch (error) {
    pageError.value = errorText(error, '卸载应用失败');
  } finally {
    actionBusy.value = null;
  }
}

onMounted(() => {
  void loadCatalog(false);
  ensureSelectedNode();
  if (selectedNodeId.value) void loadInstalled(false);
});
</script>

<template>
  <div class="mx-auto max-w-[1680px] px-4 py-5 sm:px-6">
    <div class="mb-4 flex flex-wrap items-center gap-2">
      <h1 class="page-title">应用商店</h1>
      <span class="chip">{{ catalogSource === 'local' ? '本地文件' : '远端仓库' }}</span>
      <div class="ml-auto flex items-center gap-1.5">
        <UTooltip text="刷新应用列表">
          <UButton
            color="neutral"
            variant="outline"
            square
            icon="i-lucide-refresh-cw"
            :loading="catalogLoading"
            aria-label="刷新应用列表"
            @click="loadCatalog(true)"
          />
        </UTooltip>
      </div>
    </div>

    <p v-if="pageError" class="mb-3 flex items-start justify-between gap-3 rounded-[4px] border border-[var(--app-line)] bg-[var(--app-panel)] px-3 py-2 text-[12px] text-[var(--app-danger)]">
      <span class="break-words">{{ pageError }}</span>
      <button type="button" class="shrink-0 text-[var(--app-text-3)] hover:text-[var(--app-text)]" @click="pageError = ''">关闭</button>
    </p>

    <div v-if="nodesStore.loaded && nodes.length === 0" class="panel flex flex-col items-center justify-center gap-3 py-20">
      <UIcon name="i-lucide-store" class="size-6 text-[var(--app-text-3)]" />
      <p class="text-[13px] text-[var(--app-text-2)]">暂无可用节点</p>
      <UButton color="primary" icon="i-lucide-plus" @click="router.push({ name: 'dashboard' })">添加节点</UButton>
    </div>

    <template v-else>
      <section class="panel mb-4 flex flex-wrap items-center gap-2 px-3.5 py-3">
        <label class="flex items-center gap-2">
          <span class="field-label shrink-0">目标节点</span>
          <select v-model="selectedNodeId" class="field-input w-[200px] text-[12px]">
            <option value="">{{ nodes.length === 0 ? '加载中' : '选择节点' }}</option>
            <option v-for="item in nodes" :key="item.id" :value="item.id">
              {{ item.name }} · {{ item.status === 'online' ? '在线' : '离线' }}
            </option>
          </select>
        </label>
        <div class="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">
          <div class="segmented max-w-full overflow-x-auto">
            <button
              v-for="item in categories"
              :key="item"
              type="button"
              :data-active="category === item"
              @click="category = item"
            >
              {{ item === 'all' ? '全部' : item }}
            </button>
          </div>
        </div>
        <div class="relative ml-auto">
          <UIcon name="i-lucide-search" class="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-[var(--app-text-3)]" />
          <input v-model="query" class="field-input w-[200px] pl-8 text-[12px]" placeholder="搜索应用" />
        </div>
      </section>

      <section class="panel mb-4 overflow-hidden">
        <div class="flex h-11 items-center gap-2 border-b border-[var(--app-line)] px-3.5">
          <h2 class="section-title">已安装</h2>
          <span class="font-mono text-[10.5px] text-[var(--app-text-3)]">{{ installed.length }}</span>
          <span v-if="selectedNode && !selectedOnline" class="ml-auto font-mono text-[10.5px] text-[var(--app-text-3)]">节点离线</span>
        </div>
        <div v-if="installedLoading && installed.length === 0" class="flex items-center justify-center py-12 text-[12px] text-[var(--app-text-3)]">加载中</div>
        <div v-else-if="installedError && installed.length === 0" class="flex flex-col items-center justify-center gap-3 py-12">
          <p class="max-w-[420px] text-center text-[12.5px] text-[var(--app-text-2)]">{{ installedError }}</p>
          <UButton color="neutral" variant="outline" size="xs" @click="loadInstalled(false)">重试</UButton>
        </div>
        <div v-else-if="installed.length === 0" class="py-10 text-center text-[12px] text-[var(--app-text-3)]">该节点尚未安装应用</div>
        <div v-else class="overflow-x-auto">
          <table class="data-table min-w-[720px]">
            <thead>
              <tr>
                <th>应用</th>
                <th>项目</th>
                <th>状态</th>
                <th>安装时间</th>
                <th class="w-[210px] text-right">操作</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="app in installed" :key="app.id">
                <td>
                  <div class="flex items-center gap-2">
                    <span class="text-[12.5px] font-medium text-[var(--app-text)]">{{ app.appName }}</span>
                    <span class="chip">{{ app.category }}</span>
                  </div>
                </td>
                <td class="font-mono text-[11.5px] text-[var(--app-text-2)]">{{ app.projectName }}</td>
                <td>
                  <span class="inline-flex items-center gap-1.5 text-[11.5px]" :style="{ color: statusColor(app.status) }">
                    <span class="size-1.5 rounded-full" :style="{ backgroundColor: statusColor(app.status) }" />
                    {{ statusLabel(app.status) }}
                  </span>
                </td>
                <td class="font-mono text-[11px] text-[var(--app-text-3)]">{{ formatDateTime(app.createdAt) }}</td>
                <td>
                  <div class="flex items-center justify-end gap-1">
                    <template v-if="confirmingUninstall === app.id">
                      <UButton color="error" size="xs" :loading="actionBusy === app.id" @click="uninstall(app)">确认卸载</UButton>
                      <UButton color="neutral" variant="ghost" size="xs" @click="confirmingUninstall = null">取消</UButton>
                    </template>
                    <template v-else>
                      <UButton
                        v-if="app.status !== 'running'"
                        color="neutral"
                        variant="outline"
                        size="xs"
                        icon="i-lucide-play"
                        :loading="actionBusy === app.id"
                        :disabled="!selectedOnline"
                        @click="runAction(app, 'up')"
                      >
                        启动
                      </UButton>
                      <UButton
                        v-if="app.status === 'running' || app.status === 'partial'"
                        color="neutral"
                        variant="outline"
                        size="xs"
                        icon="i-lucide-square"
                        :loading="actionBusy === app.id"
                        :disabled="!selectedOnline"
                        @click="runAction(app, 'stop')"
                      >
                        停止
                      </UButton>
                      <UButton
                        color="neutral"
                        variant="ghost"
                        size="xs"
                        icon="i-lucide-trash-2"
                        :disabled="!selectedOnline"
                        @click="confirmingUninstall = app.id"
                      >
                        卸载
                      </UButton>
                    </template>
                  </div>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </section>

      <div class="mb-2 flex items-center gap-2">
        <h2 class="section-title">应用</h2>
        <span class="font-mono text-[10.5px] text-[var(--app-text-3)]">{{ filteredApps.length }}</span>
      </div>

      <div v-if="catalogLoading && catalog.length === 0" class="panel flex items-center justify-center py-20 text-[12px] text-[var(--app-text-3)]">加载中</div>
      <div v-else-if="catalogError && catalog.length === 0" class="panel flex flex-col items-center justify-center gap-3 py-20">
        <p class="max-w-[480px] text-center text-[12.5px] text-[var(--app-text-2)]">{{ catalogError }}</p>
        <UButton color="neutral" variant="outline" icon="i-lucide-refresh-cw" @click="loadCatalog(true)">重试</UButton>
      </div>
      <div v-else-if="filteredApps.length === 0" class="panel flex flex-col items-center justify-center gap-3 py-20">
        <UIcon name="i-lucide-store" class="size-6 text-[var(--app-text-3)]" />
        <p class="text-[13px] text-[var(--app-text-2)]">没有匹配的应用</p>
      </div>
      <div v-else class="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
        <article
          v-for="app in filteredApps"
          :key="app.id"
          class="panel flex flex-col p-3.5 transition-colors duration-150 hover:border-[var(--app-line-strong)]"
        >
          <div class="flex items-start gap-2.5">
            <span class="flex size-9 shrink-0 items-center justify-center rounded-[6px] border border-[var(--app-line)] bg-[var(--app-panel-2)] text-[var(--app-accent)]">
              <UIcon :name="categoryIcon(app.category)" class="size-[17px]" />
            </span>
            <div class="min-w-0 flex-1">
              <div class="flex items-center gap-2">
                <h3 class="truncate text-[13px] font-semibold text-[var(--app-text)]">{{ app.name }}</h3>
                <span class="chip shrink-0 font-mono">{{ app.version }}</span>
              </div>
              <p class="mt-0.5 truncate font-mono text-[10px] text-[var(--app-text-3)]">{{ app.id }} · {{ app.category }}</p>
            </div>
          </div>
          <p class="mt-3 line-clamp-2 min-h-[34px] text-[11.5px] leading-relaxed text-[var(--app-text-2)]">{{ app.description || '—' }}</p>
          <div class="mt-3 flex items-center justify-between border-t border-[var(--app-line)] pt-3">
            <span class="font-mono text-[10px] text-[var(--app-text-3)]">{{ app.params.length }} 个参数</span>
            <UTooltip :text="selectedNode && !selectedOnline ? '节点离线' : ''">
              <UButton
                color="primary"
                size="xs"
                icon="i-lucide-download"
                :disabled="!selectedNode || !selectedOnline"
                @click="openInstall(app)"
              >
                安装
              </UButton>
            </UTooltip>
          </div>
        </article>
      </div>
    </template>

    <AppInstallModal
      v-model:open="installOpen"
      :node-id="selectedNodeId"
      :node-name="selectedNode?.name ?? ''"
      :item="installTarget"
      @done="onInstalled"
    />
  </div>
</template>
