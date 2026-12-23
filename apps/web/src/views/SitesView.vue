<script setup lang="ts">
import type { Certificate, Site, SiteRuntime, SiteStatus } from '@xekipanel/protocol';
import { computed, onMounted, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { api } from '@/api';
import SiteConfigModal from '@/components/SiteConfigModal.vue';
import SiteModal from '@/components/SiteModal.vue';
import ToggleSwitch from '@/components/ToggleSwitch.vue';
import { useNodesStore } from '@/stores/nodes';
import { formatDateTime } from '@/utils/format';

const route = useRoute();
const router = useRouter();
const nodesStore = useNodesStore();

const nodeId = computed(() => String(route.params.nodeId ?? ''));
const node = computed(() => nodesStore.nodeById(nodeId.value));
const online = computed(() => node.value?.status === 'online');

const runtime = ref<SiteRuntime | null>(null);
const runtimeLoading = ref(false);
const runtimeBusy = ref(false);
const runtimeError = ref('');
const runtimeRemoveOpen = ref(false);
const runtimeRemoveError = ref('');
const pageNotice = ref('');
const sites = ref<Site[]>([]);
const loading = ref(false);
const sitesError = ref('');
const pageError = ref('');
const certificates = ref<Certificate[]>([]);

const modalOpen = ref(false);
const editingSite = ref<Site | null>(null);
const configOpen = ref(false);
const configSite = ref<Site | null>(null);
const togglingId = ref<string | null>(null);
const applyingId = ref<string | null>(null);
const deleteTarget = ref<Site | null>(null);
const deleting = ref(false);
const deleteError = ref('');
const deleteOpen = computed({
  get: () => deleteTarget.value !== null,
  set: (value: boolean) => {
    if (!value && !deleting.value) deleteTarget.value = null;
  },
});

let runtimeSeq = 0;
let sitesSeq = 0;

const engineLabel = computed(() => {
  switch (runtime.value?.engine) {
    case 'openresty':
      return 'OpenResty';
    case 'caddy':
      return 'Caddy';
    default:
      return 'Nginx';
  }
});
const certName = computed(() => {
  const map = new Map<string, string>();
  for (const cert of certificates.value) map.set(cert.id, cert.name);
  return map;
});

function errorText(error: unknown, fallback: string): string {
  return error instanceof Error ? error.message : fallback;
}

function statusLabel(status: SiteStatus): string {
  switch (status) {
    case 'applied':
      return '已生效';
    case 'pending':
      return '应用中';
    case 'disabled':
      return '已停用';
    default:
      return '异常';
  }
}

function statusColor(status: SiteStatus): string {
  switch (status) {
    case 'applied':
      return 'var(--app-accent)';
    case 'pending':
      return 'var(--app-warn)';
    case 'error':
      return 'var(--app-danger)';
    default:
      return 'var(--app-text-3)';
  }
}

async function loadRuntime(silent = false) {
  const id = nodeId.value;
  const seq = ++runtimeSeq;
  if (!silent) runtimeLoading.value = true;
  try {
    const result = await api.getSiteRuntime(id);
    if (seq !== runtimeSeq || id !== nodeId.value) return;
    runtime.value = result.runtime;
    runtimeError.value = '';
  } catch (error) {
    if (seq !== runtimeSeq) return;
    runtimeError.value = errorText(error, '运行时状态加载失败');
  } finally {
    if (seq === runtimeSeq) runtimeLoading.value = false;
  }
}

async function loadSites(silent = false) {
  const id = nodeId.value;
  const seq = ++sitesSeq;
  if (!silent) loading.value = true;
  try {
    const result = await api.listSites(id);
    if (seq !== sitesSeq || id !== nodeId.value) return;
    sites.value = result.sites;
    sitesError.value = '';
  } catch (error) {
    if (seq !== sitesSeq) return;
    sitesError.value = errorText(error, '站点列表加载失败');
  } finally {
    if (seq === sitesSeq) loading.value = false;
  }
}

async function loadCertificates() {
  try {
    certificates.value = (await api.listCertificates()).certificates;
  } catch {
    certificates.value = [];
  }
}

function refreshAll(silent = false) {
  void loadRuntime(silent);
  void loadSites(silent);
  if (!silent) void loadCertificates();
}

async function installRuntime() {
  if (runtimeBusy.value || !online.value) return;
  pageError.value = '';
  pageNotice.value = '';
  runtimeBusy.value = true;
  try {
    await api.installSiteRuntime(nodeId.value);
    await loadRuntime(false);
    await loadSites(true);
  } catch (error) {
    pageError.value = errorText(error, '部署 Web 运行时失败');
  } finally {
    runtimeBusy.value = false;
  }
}

async function reloadRuntime() {
  if (runtimeBusy.value || !online.value) return;
  pageError.value = '';
  pageNotice.value = '';
  runtimeBusy.value = true;
  try {
    await api.reloadSiteRuntime(nodeId.value);
  } catch (error) {
    pageError.value = errorText(error, '重载配置失败');
  } finally {
    runtimeBusy.value = false;
  }
}

function openRemoveRuntime() {
  if (runtimeBusy.value || !online.value) return;
  runtimeRemoveError.value = '';
  runtimeRemoveOpen.value = true;
}

async function removeRuntime() {
  if (runtimeBusy.value || !online.value) return;
  runtimeBusy.value = true;
  runtimeRemoveError.value = '';
  pageError.value = '';
  pageNotice.value = '';
  try {
    await api.removeSiteRuntime(nodeId.value);
    runtimeRemoveOpen.value = false;
    pageNotice.value = 'Web 运行时环境已删除';
    await Promise.all([loadRuntime(false), loadSites(true)]);
  } catch (error) {
    runtimeRemoveError.value = errorText(error, '删除 Web 运行时失败');
  } finally {
    runtimeBusy.value = false;
  }
}

function openCreate() {
  editingSite.value = null;
  modalOpen.value = true;
}

function openEdit(site: Site) {
  editingSite.value = site;
  modalOpen.value = true;
}

async function onSaved() {
  await Promise.all([loadSites(false), loadCertificates()]);
}

function openSiteConfig(site: Site) {
  configSite.value = site;
  configOpen.value = true;
}

async function onConfigSaved() {
  await loadSites(true);
}

async function toggleSite(site: Site) {
  if (togglingId.value) return;
  pageError.value = '';
  togglingId.value = site.id;
  try {
    const result = await api.toggleSite(site.id, !site.enabled);
    const index = sites.value.findIndex((item) => item.id === site.id);
    if (index >= 0) sites.value[index] = result.site;
  } catch (error) {
    pageError.value = errorText(error, '更新站点状态失败');
    await loadSites(true);
  } finally {
    togglingId.value = null;
  }
}

async function applySite(site: Site) {
  if (applyingId.value) return;
  pageError.value = '';
  applyingId.value = site.id;
  try {
    const result = await api.applySite(site.id);
    const index = sites.value.findIndex((item) => item.id === site.id);
    if (index >= 0) sites.value[index] = result.site;
  } catch (error) {
    pageError.value = errorText(error, '重新应用站点失败');
    await loadSites(true);
  } finally {
    applyingId.value = null;
  }
}

function askDelete(site: Site) {
  deleteError.value = '';
  deleteTarget.value = site;
}

async function confirmDelete() {
  const target = deleteTarget.value;
  if (!target || deleting.value) return;
  deleting.value = true;
  deleteError.value = '';
  try {
    await api.deleteSite(target.id);
    deleteTarget.value = null;
    await loadSites(true);
  } catch (error) {
    deleteError.value = errorText(error, '删除站点失败');
  } finally {
    deleting.value = false;
  }
}

function siteMenu(site: Site) {
  return [
    [
      { label: '编辑', icon: 'i-lucide-pencil', onSelect: () => openEdit(site) },
      { label: '编辑配置', icon: 'i-lucide-file-code-2', onSelect: () => openSiteConfig(site) },
      { label: '重新应用', icon: 'i-lucide-refresh-cw', onSelect: () => void applySite(site) },
      { label: '删除', icon: 'i-lucide-trash-2', onSelect: () => askDelete(site) },
    ],
  ];
}

function siteTarget(site: Site): string {
  return site.type === 'static' ? site.root : site.upstream;
}

function resetForNode() {
  runtimeSeq += 1;
  sitesSeq += 1;
  runtime.value = null;
  sites.value = [];
  runtimeError.value = '';
  runtimeRemoveOpen.value = false;
  runtimeRemoveError.value = '';
  pageNotice.value = '';
  sitesError.value = '';
  pageError.value = '';
  modalOpen.value = false;
  configOpen.value = false;
  configSite.value = null;
  deleteTarget.value = null;
}

watch(nodeId, () => {
  resetForNode();
  refreshAll(false);
});

onMounted(() => {
  refreshAll(false);
});
</script>

<template>
  <div class="mx-auto max-w-[1680px] px-4 py-5 sm:px-6">
    <div class="mb-4 flex flex-wrap items-center gap-2">
      <h1 class="page-title">网站</h1>
      <span class="hidden items-center gap-1.5 sm:inline-flex">
        <span class="status-dot" :data-online="online" />
        <span class="font-mono text-[11px] text-[var(--app-text-3)]">{{ node?.name ?? '--' }}</span>
      </span>
      <div class="ml-auto flex items-center gap-1.5">
        <UTooltip text="刷新">
          <UButton color="neutral" variant="outline" square icon="i-lucide-refresh-cw" :loading="loading || runtimeLoading" :disabled="!node" aria-label="刷新" @click="refreshAll(false)" />
        </UTooltip>
        <UButton color="primary" icon="i-lucide-plus" :disabled="!node || !online" @click="openCreate">新建站点</UButton>
      </div>
    </div>

    <p v-if="pageError" class="mb-3 flex items-start justify-between gap-3 rounded-[4px] border border-[var(--app-line)] bg-[var(--app-panel)] px-3 py-2 text-[12px] text-[var(--app-danger)]">
      <span class="break-words">{{ pageError }}</span>
      <button type="button" class="shrink-0 text-[var(--app-text-3)] hover:text-[var(--app-text)]" @click="pageError = ''">关闭</button>
    </p>
    <p v-if="pageNotice" class="mb-3 flex items-start justify-between gap-3 rounded-[4px] border border-[var(--app-line)] bg-[var(--app-panel)] px-3 py-2 text-[12px] text-[var(--app-accent)]">
      <span class="break-words">{{ pageNotice }}</span>
      <button type="button" class="shrink-0 text-[var(--app-text-3)] hover:text-[var(--app-text)]" @click="pageNotice = ''">关闭</button>
    </p>

    <div v-if="nodesStore.loaded && !node" class="panel flex flex-col items-center justify-center gap-3 py-20">
      <UIcon name="i-lucide-server" class="size-6 text-[var(--app-text-3)]" />
      <p class="text-[13px] text-[var(--app-text-2)]">节点不存在</p>
      <UButton color="neutral" variant="outline" icon="i-lucide-arrow-left" @click="router.push({ name: 'dashboard' })">返回节点列表</UButton>
    </div>

    <template v-else>
      <section class="panel mb-4 flex flex-wrap items-center gap-3 px-3.5 py-3">
        <span class="flex size-8 items-center justify-center rounded-[6px] border border-[var(--app-line)] bg-[var(--app-panel-2)] text-[var(--app-accent)]">
          <UIcon name="i-lucide-server-cog" class="size-[16px]" />
        </span>
        <div class="min-w-0">
          <div class="flex flex-wrap items-center gap-2">
            <span class="text-[13px] font-medium text-[var(--app-text)]">{{ engineLabel }}</span>
            <span class="chip font-mono">{{ runtime?.image || '--' }}</span>
            <span v-if="runtime?.installed" class="flex items-center gap-1.5 font-mono text-[11px]" :style="{ color: runtime.running ? 'var(--app-accent)' : 'var(--app-warn)' }">
              <span class="status-dot" :data-online="runtime.running" />
              {{ runtime.running ? '运行中' : '未运行' }}
            </span>
            <span v-else-if="!runtimeError" class="font-mono text-[11px] text-[var(--app-text-3)]">未部署</span>
          </div>
          <p class="mt-1 font-mono text-[10.5px] text-[var(--app-text-3)]">
            HTTP {{ runtime?.httpPort ?? 80 }} · HTTPS {{ runtime?.httpsPort ?? 443 }}
          </p>
        </div>
        <div class="ml-auto flex items-center gap-1.5">
          <template v-if="runtimeError">
            <span class="max-w-[420px] truncate font-mono text-[11px] text-[var(--app-danger)]" :title="runtimeError">{{ runtimeError }}</span>
            <UButton color="neutral" variant="outline" size="xs" icon="i-lucide-refresh-cw" @click="loadRuntime(false)">重试</UButton>
          </template>
          <template v-else>
            <UButton
              v-if="runtime?.running"
              color="neutral"
              variant="outline"
              size="xs"
              icon="i-lucide-rotate-cw"
              :loading="runtimeBusy"
              :disabled="!online"
              @click="reloadRuntime"
            >
              重载配置
            </UButton>
            <UButton
              v-if="!runtime?.running"
              color="primary"
              size="xs"
              icon="i-lucide-container"
              :loading="runtimeBusy"
              :disabled="!online"
              @click="installRuntime"
            >
              {{ runtime?.installed ? '启动运行时' : '部署运行时' }}
            </UButton>
            <UButton
              v-if="runtime?.installed"
              color="error"
              variant="outline"
              size="xs"
              icon="i-lucide-trash-2"
              :disabled="!online || runtimeBusy"
              @click="openRemoveRuntime"
            >
              删除环境
            </UButton>
          </template>
        </div>
      </section>

      <section class="panel overflow-hidden">
        <div class="flex h-11 items-center gap-2 border-b border-[var(--app-line)] px-3.5">
          <h2 class="section-title">站点</h2>
          <span class="font-mono text-[10.5px] text-[var(--app-text-3)]">{{ sites.length }}</span>
          <span v-if="node && !online" class="ml-auto font-mono text-[10.5px] text-[var(--app-text-3)]">节点离线</span>
        </div>

        <div v-if="loading && sites.length === 0" class="flex items-center justify-center py-20 text-[12px] text-[var(--app-text-3)]">加载中</div>
        <div v-else-if="sitesError && sites.length === 0" class="flex flex-col items-center justify-center gap-3 py-20">
          <p class="max-w-[420px] text-center text-[12.5px] text-[var(--app-text-2)]">{{ sitesError }}</p>
          <UButton color="neutral" variant="outline" @click="loadSites(false)">重试</UButton>
        </div>
        <div v-else-if="sites.length === 0" class="flex flex-col items-center justify-center gap-3 py-20">
          <UIcon name="i-lucide-globe" class="size-6 text-[var(--app-text-3)]" />
          <p class="text-[13px] text-[var(--app-text-2)]">暂无站点</p>
          <UButton color="primary" icon="i-lucide-plus" :disabled="!node || !online" @click="openCreate">新建站点</UButton>
        </div>
        <div v-else class="overflow-x-auto">
          <table class="data-table min-w-[860px]">
            <thead>
              <tr>
                <th>站点</th>
                <th>类型</th>
                <th>域名</th>
                <th>目标</th>
                <th>HTTPS</th>
                <th>状态</th>
                <th class="w-[112px] text-right">操作</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="site in sites" :key="site.id">
                <td>
                  <div class="flex items-center gap-1.5">
                    <span class="text-[12.5px] font-medium text-[var(--app-text)]">{{ site.name }}</span>
                    <span v-if="site.hasCustomConfig" class="chip">已定制</span>
                  </div>
                  <p v-if="site.lastError" class="mt-0.5 max-w-[260px] truncate font-mono text-[10.5px] text-[var(--app-danger)]" :title="site.lastError">
                    {{ site.lastError }}
                  </p>
                </td>
                <td>
                  <span class="chip">{{ site.type === 'static' ? '静态' : '代理' }}</span>
                </td>
                <td class="max-w-[240px]">
                  <div class="truncate font-mono text-[11.5px] text-[var(--app-text-2)]" :title="site.domains.join(', ')">
                    {{ site.domains.join(', ') }}
                  </div>
                </td>
                <td class="max-w-[220px]">
                  <div class="truncate font-mono text-[11px] text-[var(--app-text-3)]" :title="siteTarget(site)">{{ siteTarget(site) || '--' }}</div>
                </td>
                <td>
                  <span v-if="site.ssl" class="text-[11.5px] text-[var(--app-text-2)]">{{ certName.get(site.certificateId ?? '') ?? '已启用' }}</span>
                  <span v-else class="font-mono text-[11px] text-[var(--app-text-3)]">--</span>
                </td>
                <td>
                  <span class="inline-flex items-center gap-1.5 text-[11.5px]" :style="{ color: statusColor(site.status) }">
                    <span class="size-1.5 rounded-full" :style="{ backgroundColor: statusColor(site.status) }" />
                    {{ statusLabel(site.status) }}
                  </span>
                  <span class="ml-2 font-mono text-[10px] text-[var(--app-text-3)]" :title="formatDateTime(site.updatedAt)">{{ formatDateTime(site.updatedAt) }}</span>
                </td>
                <td>
                  <div class="flex items-center justify-end gap-1">
                    <ToggleSwitch
                      :model-value="site.enabled"
                      :loading="togglingId === site.id"
                      :disabled="!online"
                      :label="site.enabled ? '停用站点' : '启用站点'"
                      @update:model-value="toggleSite(site)"
                    />
                    <UDropdownMenu :items="siteMenu(site)" :ui="{ content: 'min-w-36' }">
                      <UButton
                        color="neutral"
                        variant="ghost"
                        square
                        size="xs"
                        icon="i-lucide-ellipsis-vertical"
                        :loading="applyingId === site.id"
                        :aria-label="`站点操作 ${site.name}`"
                      />
                    </UDropdownMenu>
                  </div>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </section>
    </template>

    <UModal
      v-model:open="runtimeRemoveOpen"
      :ui="{
        content: 'w-[92vw] max-w-[440px] overflow-hidden p-0',
        header: 'p-0',
        body: 'p-0',
        footer: 'border-t border-[var(--app-line)] px-4 py-3',
      }"
    >
      <template #header="{ close }">
        <div class="flex w-full items-center justify-between border-b border-[var(--app-line)] py-3 pl-4 pr-2">
          <h2 class="text-[14px] font-semibold text-[var(--app-text)]">删除 Web 运行时环境</h2>
          <UButton color="neutral" variant="ghost" square size="sm" icon="i-lucide-x" aria-label="关闭" :disabled="runtimeBusy" @click="close" />
        </div>
      </template>
      <template #body>
        <div class="space-y-2 px-4 py-4">
          <p class="text-[12.5px] leading-6 text-[var(--app-text)]">
            将停止并删除 {{ engineLabel }} 运行时容器 xekipanel-web，所有站点将停止访问。
          </p>
          <p class="text-[11.5px] leading-5 text-[var(--app-warn)]">
            站点配置、证书和网站文件会保留，重新部署环境后可恢复。
          </p>
          <p v-if="runtimeRemoveError" class="break-words rounded-[4px] border border-[var(--app-line)] bg-[var(--app-danger-soft)] px-3 py-2 font-mono text-[11px] text-[var(--app-danger)]">{{ runtimeRemoveError }}</p>
        </div>
      </template>
      <template #footer>
        <div class="flex w-full items-center justify-end gap-2">
          <UButton color="neutral" variant="ghost" :disabled="runtimeBusy" @click="runtimeRemoveOpen = false">取消</UButton>
          <UButton color="error" icon="i-lucide-trash-2" :loading="runtimeBusy" @click="removeRuntime">删除环境</UButton>
        </div>
      </template>
    </UModal>

    <SiteModal v-model:open="modalOpen" :node-id="nodeId" :site="editingSite" @done="onSaved" />
    <SiteConfigModal
      v-model:open="configOpen"
      :site="configSite"
      :node-online="online"
      :runtime-running="Boolean(runtime?.running)"
      @saved="onConfigSaved"
    />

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
          <h2 class="text-[14px] font-semibold text-[var(--app-text)]">删除站点</h2>
          <UButton color="neutral" variant="ghost" square size="sm" icon="i-lucide-x" aria-label="关闭" :disabled="deleting" @click="close" />
        </div>
      </template>
      <template #body>
        <div class="space-y-2 px-4 py-4">
          <p class="break-words text-[12.5px] text-[var(--app-text-2)]">确定删除站点 {{ deleteTarget?.name }}？</p>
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
