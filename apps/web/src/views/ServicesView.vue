<script setup lang="ts">
import type {
  CustomServiceDefinition,
  EditableRunlevel,
  ServiceAction,
  ServiceItem,
  ServicesOverview,
} from '@xekipanel/protocol';
import { computed, onMounted, reactive, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { api } from '@/api';
import ToggleSwitch from '@/components/ToggleSwitch.vue';
import { useAuthStore } from '@/stores/auth';
import { useNodesStore } from '@/stores/nodes';

const route = useRoute();
const router = useRouter();
const auth = useAuthStore();
const nodesStore = useNodesStore();

const nodeId = computed(() => String(route.params.nodeId ?? ''));
const node = computed(() => nodesStore.nodeById(nodeId.value));
const canWrite = computed(() => auth.canWrite);

const overview = ref<ServicesOverview | null>(null);
const loading = ref(false);
const loadError = ref('');
const actionError = ref('');
const notice = ref('');
const busyName = ref<string | null>(null);

const search = ref('');
const sourceFilter = ref<'all' | 'custom' | 'system'>('all');

let loadSeq = 0;

const SELF_SERVICE = 'xekipanel-agent';
const CRITICAL_SERVICES = new Set(['sshd', 'ssh', 'networking', 'network', 'net', 'dhcpcd', 'wpa_supplicant']);
const EDITABLE_RUNLEVELS: EditableRunlevel[] = ['boot', 'default', 'nonetwork', 'single'];

const STATUS_LABELS: Record<ServiceItem['status'], string> = {
  started: '运行中',
  stopped: '已停止',
  starting: '启动中',
  stopping: '停止中',
  inactive: '未激活',
  crashed: '已崩溃',
  unknown: '未知',
};

function errorText(error: unknown, fallback: string): string {
  return error instanceof Error ? error.message : fallback;
}

function errorCode(error: unknown): string {
  return (error as { code?: string } | null)?.code ?? '';
}

function isCritical(item: ServiceItem): boolean {
  const base = item.name.split('.')[0] ?? item.name;
  return CRITICAL_SERVICES.has(base) || CRITICAL_SERVICES.has(item.name);
}

function isSelf(item: ServiceItem): boolean {
  return item.name === SELF_SERVICE;
}

const filteredServices = computed(() => {
  const items = overview.value?.services ?? [];
  const query = search.value.trim().toLowerCase();
  return items.filter((item) => {
    if (sourceFilter.value !== 'all' && item.source !== sourceFilter.value) return false;
    if (!query) return true;
    return (
      item.name.toLowerCase().includes(query) ||
      item.description.toLowerCase().includes(query) ||
      item.status.includes(query)
    );
  });
});

async function load(silent = false) {
  const id = nodeId.value;
  if (!id) return;
  const seq = ++loadSeq;
  if (!silent) loading.value = true;
  try {
    const result = await api.listServices(id);
    if (seq !== loadSeq) return;
    overview.value = result;
    loadError.value = '';
  } catch (error) {
    if (seq !== loadSeq) return;
    loadError.value =
      errorCode(error) === 'method_not_found'
        ? '节点 Agent 版本过旧，尚未支持服务管理，请先升级 Agent'
        : errorText(error, '服务列表加载失败');
  } finally {
    if (seq === loadSeq) loading.value = false;
  }
}

function resetForNode() {
  loadSeq += 1;
  overview.value = null;
  loading.value = false;
  loadError.value = '';
  actionError.value = '';
  notice.value = '';
  busyName.value = null;
  search.value = '';
  sourceFilter.value = 'all';
  customModalOpen.value = false;
  logsModalOpen.value = false;
  runlevelsTarget.value = null;
  actionConfirm.value = null;
  deleteTarget.value = null;
}

// ---- start / stop / restart ----
interface PendingAction {
  item: ServiceItem;
  action: ServiceAction;
}
const actionConfirm = ref<PendingAction | null>(null);
const actionConfirmOpen = computed({
  get: () => actionConfirm.value !== null,
  set: (value: boolean) => {
    if (!value && busyName.value === null) actionConfirm.value = null;
  },
});

const ACTION_LABELS: Record<ServiceAction, string> = {
  start: '启动',
  stop: '停止',
  restart: '重启',
};

function askAction(item: ServiceItem, action: ServiceAction) {
  if (!canWrite.value || busyName.value || isSelf(item)) return;
  actionError.value = '';
  notice.value = '';
  if (action === 'start') {
    void executeAction(item, action);
    return;
  }
  actionConfirm.value = { item, action };
}

async function executeAction(item: ServiceItem, action: ServiceAction) {
  if (busyName.value) return;
  busyName.value = item.name;
  actionError.value = '';
  notice.value = '';
  try {
    await api.serviceAction(nodeId.value, { name: item.name, action });
    actionConfirm.value = null;
    notice.value = `${item.name} 已${ACTION_LABELS[action]}`;
    await load(true);
  } catch (error) {
    actionConfirm.value = null;
    actionError.value = errorText(error, `${ACTION_LABELS[action]}失败`);
  } finally {
    busyName.value = null;
  }
}

// ---- runlevels ----
const runlevelsTarget = ref<ServiceItem | null>(null);
const runlevelsDraft = ref<EditableRunlevel[]>([]);
const runlevelsSaving = ref(false);
const runlevelsError = ref('');

const runlevelsOpen = computed({
  get: () => runlevelsTarget.value !== null,
  set: (value: boolean) => {
    if (!value && !runlevelsSaving.value) runlevelsTarget.value = null;
  },
});

function openRunlevels(item: ServiceItem) {
  if (!canWrite.value || isSelf(item)) return;
  runlevelsError.value = '';
  runlevelsTarget.value = item;
  runlevelsDraft.value = EDITABLE_RUNLEVELS.filter((level) => item.runlevels.includes(level));
}

function toggleRunlevel(level: EditableRunlevel, checked: boolean) {
  const set = new Set(runlevelsDraft.value);
  if (checked) set.add(level);
  else set.delete(level);
  runlevelsDraft.value = EDITABLE_RUNLEVELS.filter((candidate) => set.has(candidate));
}

async function saveRunlevels() {
  const target = runlevelsTarget.value;
  if (!target || runlevelsSaving.value) return;
  runlevelsSaving.value = true;
  runlevelsError.value = '';
  try {
    await api.setServiceRunlevels(nodeId.value, { name: target.name, runlevels: runlevelsDraft.value });
    runlevelsTarget.value = null;
    notice.value = `${target.name} 开机启动设置已更新`;
    await load(true);
  } catch (error) {
    runlevelsError.value = errorText(error, '更新开机启动设置失败');
  } finally {
    runlevelsSaving.value = false;
  }
}

// ---- custom services ----
const customModalOpen = ref(false);
const customSaving = ref(false);
const customError = ref('');
const editingName = ref<string>('');
const envText = ref('');
const argsText = ref('');

const customForm = reactive<CustomServiceDefinition>({
  name: '',
  description: '',
  command: '',
  args: [],
  workingDirectory: '',
  user: 'root',
  environment: {},
  autoRestart: false,
  restartDelaySeconds: 2,
});

function envToText(env: Record<string, string>): string {
  return Object.entries(env)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([key, value]) => `${key}=${value}`)
    .join('\n');
}

function resetCustomForm() {
  Object.assign(customForm, {
    name: '',
    description: '',
    command: '',
    args: [],
    workingDirectory: '',
    user: 'root',
    environment: {},
    autoRestart: false,
    restartDelaySeconds: 2,
  });
  editingName.value = '';
  envText.value = '';
  argsText.value = '';
  customError.value = '';
}

function openCreateCustom() {
  if (!canWrite.value || !overview.value?.available) return;
  resetCustomForm();
  customModalOpen.value = true;
}

async function openEditCustom(item: ServiceItem) {
  if (!item.customName || !canWrite.value) return;
  resetCustomForm();
  editingName.value = item.customName;
  customError.value = '';
  customModalOpen.value = true;
  try {
    const result = await api.getCustomService(nodeId.value, item.customName);
    Object.assign(customForm, result.definition);
    envText.value = envToText(result.definition.environment ?? {});
    argsText.value = (result.definition.args ?? []).join('\n');
  } catch (error) {
    customModalOpen.value = false;
    actionError.value = errorText(error, '读取守护进程定义失败');
  }
}

function parseEnvText(): Record<string, string> | null {
  const env: Record<string, string> = {};
  for (const rawLine of envText.value.split('\n')) {
    const line = rawLine.trim();
    if (!line) continue;
    const idx = line.indexOf('=');
    if (idx <= 0) return null;
    const key = line.slice(0, idx).trim();
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) return null;
    if (key in env) return null;
    env[key] = line.slice(idx + 1);
  }
  return env;
}

function validateCustomForm(): string {
  if (!customForm.name || !/^[a-z][a-z0-9-]{0,47}$/.test(customForm.name) || customForm.name.endsWith('-')) {
    return '名称需为小写字母开头，仅含小写字母、数字和连字符，且不能以连字符结尾';
  }
  if (customForm.name === 'agent') return '该名称为 Agent 自身服务保留名称';
  if (editingName.value && customForm.name !== editingName.value) return '编辑时不能更改名称';
  if (!customForm.command.startsWith('/')) return '启动命令必须是绝对路径，例如 /usr/bin/myapp';
  if (!/^[a-z_][a-z0-9_-]*$/.test(customForm.user.trim() || 'root')) return '运行用户名称无效';
  if (!Number.isInteger(customForm.restartDelaySeconds) || customForm.restartDelaySeconds < 1 || customForm.restartDelaySeconds > 60) {
    return '重启延迟需为 1–60 秒';
  }
  if (parseEnvText() === null) return '环境变量格式无效，每行一个 KEY=VALUE，名称不可重复';
  return '';
}

async function saveCustom() {
  if (customSaving.value) return;
  const validationError = validateCustomForm();
  if (validationError) {
    customError.value = validationError;
    return;
  }
  const env = parseEnvText() ?? {};
  const args = argsText.value
    .split('\n')
    .map((line) => line)
    .filter((line, index, lines) => !(line === '' && index === lines.length - 1))
    .filter((line) => line !== '');
  const definition: CustomServiceDefinition = {
    name: customForm.name.trim(),
    description: customForm.description.trim(),
    command: customForm.command.trim(),
    args,
    workingDirectory: customForm.workingDirectory.trim(),
    user: customForm.user.trim() || 'root',
    environment: env,
    autoRestart: customForm.autoRestart,
    restartDelaySeconds: Number(customForm.restartDelaySeconds),
  };
  customSaving.value = true;
  customError.value = '';
  try {
    if (editingName.value) {
      await api.updateCustomService(nodeId.value, editingName.value, definition);
      notice.value = `守护进程 ${definition.name} 已更新`;
    } else {
      await api.createCustomService(nodeId.value, definition);
      notice.value = `守护进程 ${definition.name} 已创建并启动`;
    }
    customModalOpen.value = false;
    await load(true);
  } catch (error) {
    customError.value = errorText(error, '保存守护进程失败');
  } finally {
    customSaving.value = false;
  }
}

// ---- delete custom ----
const deleteTarget = ref<ServiceItem | null>(null);
const deleteError = ref('');
const deleteOpen = computed({
  get: () => deleteTarget.value !== null,
  set: (value: boolean) => {
    if (!value && busyName.value === null) deleteTarget.value = null;
  },
});

function askDelete(item: ServiceItem) {
  if (!item.customName || !canWrite.value || busyName.value) return;
  deleteError.value = '';
  deleteTarget.value = item;
}

async function confirmDelete() {
  const target = deleteTarget.value;
  if (!target?.customName || busyName.value) return;
  busyName.value = target.name;
  deleteError.value = '';
  try {
    await api.deleteCustomService(nodeId.value, target.customName);
    deleteTarget.value = null;
    notice.value = `守护进程 ${target.customName} 已删除`;
    await load(true);
  } catch (error) {
    deleteError.value = errorText(error, '删除守护进程失败');
  } finally {
    busyName.value = null;
  }
}

// ---- logs ----
const logsModalOpen = ref(false);
const logsLoading = ref(false);
const logsError = ref('');
const logsName = ref('');
const logsPath = ref('');
const logsContent = ref('');
const logsSize = ref(0);
const logsTruncated = ref(false);

async function openLogs(item: ServiceItem) {
  if (!item.customName) return;
  logsName.value = item.customName;
  logsPath.value = '';
  logsContent.value = '';
  logsSize.value = 0;
  logsTruncated.value = false;
  logsError.value = '';
  logsModalOpen.value = true;
  logsLoading.value = true;
  try {
    const result = await api.getCustomServiceLogs(nodeId.value, item.customName, 300);
    logsPath.value = result.path;
    logsContent.value = result.content;
    logsSize.value = result.sizeBytes;
    logsTruncated.value = result.truncated;
  } catch (error) {
    logsError.value = errorText(error, '读取日志失败');
  } finally {
    logsLoading.value = false;
  }
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

watch(nodeId, () => {
  resetForNode();
  void load(false);
});

onMounted(() => {
  void load(false);
});
</script>

<template>
  <div class="mx-auto max-w-[1680px] px-4 py-5 sm:px-6">
    <div class="mb-4 flex flex-wrap items-center gap-2">
      <h1 class="page-title">守护服务</h1>
      <span class="hidden items-center gap-1.5 sm:inline-flex">
        <span class="status-dot" :data-online="node?.status === 'online'" />
        <span class="font-mono text-[11px] text-[var(--app-text-3)]">{{ node?.name ?? '--' }}</span>
      </span>
      <span v-if="overview?.available" class="chip">OpenRC</span>
      <span v-if="overview?.superviseDaemon" class="chip" title="节点支持 supervise-daemon，可启用自动重启">自动重启可用</span>
    </div>

    <div v-if="nodesStore.loaded && !node" class="panel flex flex-col items-center justify-center gap-3 py-20">
      <UIcon name="i-lucide-server" class="size-6 text-[var(--app-text-3)]" />
      <p class="text-[13px] text-[var(--app-text-2)]">节点不存在</p>
      <UButton color="neutral" variant="outline" icon="i-lucide-arrow-left" @click="router.push({ name: 'dashboard' })">返回节点列表</UButton>
    </div>

    <section v-else class="panel overflow-hidden">
      <div class="flex min-h-11 flex-wrap items-center gap-2 border-b border-[var(--app-line)] px-3.5 py-1.5">
        <h2 class="section-title">OpenRC 服务</h2>
        <span v-if="overview" class="text-[11.5px] text-[var(--app-text-3)]">共 {{ overview.total }} 个</span>
        <div class="ml-auto flex flex-wrap items-center gap-1.5">
          <input
            v-model="search"
            class="field-input w-[160px] text-[12px]"
            type="text"
            placeholder="搜索服务"
            aria-label="搜索服务"
          />
          <select v-model="sourceFilter" class="field-input w-[110px] text-[12px]" aria-label="来源筛选">
            <option value="all">全部</option>
            <option value="custom">自定义</option>
            <option value="system">系统</option>
          </select>
          <UButton
            color="primary"
            variant="soft"
            size="xs"
            icon="i-lucide-plus"
            :disabled="!canWrite || !overview?.available"
            @click="openCreateCustom"
          >
            新建守护进程
          </UButton>
          <UTooltip text="刷新">
            <UButton
              color="neutral"
              variant="outline"
              square
              size="xs"
              icon="i-lucide-rotate-cw"
              :loading="loading"
              aria-label="刷新服务列表"
              @click="load(false)"
            />
          </UTooltip>
        </div>
      </div>

      <p v-if="actionError" class="flex items-start justify-between gap-3 border-b border-[var(--app-line)] px-3.5 py-2 text-[12px] text-[var(--app-danger)]">
        <span class="break-words">{{ actionError }}</span>
        <button type="button" class="shrink-0 text-[var(--app-text-3)] hover:text-[var(--app-text)]" @click="actionError = ''">关闭</button>
      </p>
      <p v-if="notice" class="flex items-start justify-between gap-3 border-b border-[var(--app-line)] px-3.5 py-2 text-[12px] text-[var(--app-accent)]">
        <span class="break-words">{{ notice }}</span>
        <button type="button" class="shrink-0 text-[var(--app-text-3)] hover:text-[var(--app-text)]" @click="notice = ''">关闭</button>
      </p>

      <div v-if="loading && !overview" class="flex items-center justify-center py-20 text-[12px] text-[var(--app-text-3)]">加载中</div>
      <div v-else-if="loadError && !overview" class="flex flex-col items-center justify-center gap-3 py-20">
        <p class="max-w-[420px] text-center text-[12.5px] text-[var(--app-text-2)]">{{ loadError }}</p>
        <UButton color="neutral" variant="outline" @click="load(false)">重试</UButton>
      </div>
      <div v-else-if="overview && !overview.available" class="flex flex-col items-center justify-center gap-3 px-4 py-20">
        <UIcon name="i-lucide-cog" class="size-6 text-[var(--app-text-3)]" />
        <p class="max-w-[420px] break-words text-center text-[13px] text-[var(--app-text-2)]">
          {{ overview.reason || '该节点不支持 OpenRC 服务管理' }}
        </p>
        <UButton color="neutral" variant="outline" @click="load(false)">重新检测</UButton>
      </div>
      <template v-else-if="overview">
        <div v-if="filteredServices.length === 0" class="flex flex-col items-center justify-center gap-3 py-16">
          <UIcon name="i-lucide-cog" class="size-6 text-[var(--app-text-3)]" />
          <p class="text-[13px] text-[var(--app-text-2)]">{{ search || sourceFilter !== 'all' ? '没有匹配的服务' : '暂无服务' }}</p>
          <UButton v-if="canWrite && overview.available" color="primary" icon="i-lucide-plus" @click="openCreateCustom">新建守护进程</UButton>
        </div>
        <div v-else class="overflow-x-auto">
          <table class="data-table min-w-[820px]">
            <thead>
              <tr>
                <th>服务</th>
                <th class="w-[140px]">状态</th>
                <th class="w-[200px]">开机运行级别</th>
                <th class="w-[300px] text-right">操作</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="item in filteredServices" :key="item.name">
                <td>
                  <div class="flex flex-wrap items-center gap-1.5">
                    <span class="font-mono text-[12px] text-[var(--app-text)]">{{ item.name }}</span>
                    <span v-if="item.source === 'custom'" class="chip" title="由 XekiPanel 生成并托管">自定义</span>
                    <span v-else class="chip">系统</span>
                    <span v-if="isSelf(item)" class="chip" title="Agent 自身服务，不可通过面板控制">本机 Agent</span>
                    <span v-else-if="isCritical(item)" class="chip" title="关键系统服务，操作前请确认">关键</span>
                  </div>
                  <p v-if="item.description" class="mt-0.5 max-w-[380px] truncate text-[11px] text-[var(--app-text-3)]" :title="item.description">
                    {{ item.description }}
                  </p>
                </td>
                <td>
                  <span
                    class="inline-flex items-center gap-1.5 whitespace-nowrap text-[11.5px]"
                    :style="{ color: item.status === 'started' ? 'var(--app-accent)' : item.status === 'crashed' ? 'var(--app-danger)' : 'var(--app-text-3)' }"
                  >
                    <span
                      class="size-1.5 rounded-full"
                      :style="{
                        backgroundColor:
                          item.status === 'started' ? 'var(--app-accent)' : item.status === 'crashed' ? 'var(--app-danger)' : 'var(--app-text-3)',
                      }"
                    />
                    {{ STATUS_LABELS[item.status] }}
                  </span>
                </td>
                <td>
                  <div class="flex flex-wrap gap-1">
                    <span v-for="level in item.runlevels" :key="level" class="chip">{{ level }}</span>
                    <span v-if="item.runlevels.length === 0" class="text-[11px] text-[var(--app-text-3)]">未启用</span>
                  </div>
                </td>
                <td>
                  <div class="flex flex-wrap items-center justify-end gap-1">
                    <UButton
                      v-if="item.status === 'started' || item.status === 'starting'"
                      color="neutral"
                      variant="outline"
                      size="xs"
                      icon="i-lucide-square"
                      :loading="busyName === item.name"
                      :disabled="!canWrite || busyName !== null || isSelf(item)"
                      @click="askAction(item, 'stop')"
                    >
                      停止
                    </UButton>
                    <UButton
                      v-else
                      color="primary"
                      variant="soft"
                      size="xs"
                      icon="i-lucide-play"
                      :loading="busyName === item.name"
                      :disabled="!canWrite || busyName !== null || isSelf(item)"
                      @click="askAction(item, 'start')"
                    >
                      启动
                    </UButton>
                    <UButton
                      color="neutral"
                      variant="outline"
                      size="xs"
                      icon="i-lucide-rotate-cw"
                      :disabled="!canWrite || busyName !== null || isSelf(item)"
                      @click="askAction(item, 'restart')"
                    >
                      重启
                    </UButton>
                    <UButton
                      color="neutral"
                      variant="ghost"
                      size="xs"
                      :disabled="!canWrite || busyName !== null || isSelf(item)"
                      @click="openRunlevels(item)"
                    >
                      开机启动
                    </UButton>
                    <template v-if="item.source === 'custom'">
                      <UTooltip text="查看日志">
                        <UButton color="neutral" variant="ghost" square size="xs" icon="i-lucide-scroll-text" :aria-label="`查看 ${item.name} 日志`" @click="openLogs(item)" />
                      </UTooltip>
                      <UTooltip text="编辑">
                        <UButton
                          color="neutral"
                          variant="ghost"
                          square
                          size="xs"
                          icon="i-lucide-pencil"
                          :disabled="!canWrite || busyName !== null"
                          :aria-label="`编辑 ${item.name}`"
                          @click="openEditCustom(item)"
                        />
                      </UTooltip>
                      <UTooltip text="删除">
                        <UButton
                          color="neutral"
                          variant="ghost"
                          square
                          size="xs"
                          icon="i-lucide-trash-2"
                          :disabled="!canWrite || busyName !== null"
                          :aria-label="`删除 ${item.name}`"
                          @click="askDelete(item)"
                        />
                      </UTooltip>
                    </template>
                  </div>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </template>
    </section>

    <!-- Action confirm -->
    <UModal
      v-model:open="actionConfirmOpen"
      :ui="{
        content: 'w-[92vw] max-w-[420px] overflow-hidden p-0',
        header: 'p-0',
        body: 'p-0',
        footer: 'border-t border-[var(--app-line)] px-4 py-3',
      }"
    >
      <template #header="{ close }">
        <div class="flex w-full items-center justify-between border-b border-[var(--app-line)] py-3 pl-4 pr-2">
          <h2 class="text-[14px] font-semibold text-[var(--app-text)]">
            {{ actionConfirm ? `${ACTION_LABELS[actionConfirm.action]}服务` : '' }}
          </h2>
          <UButton color="neutral" variant="ghost" square size="sm" icon="i-lucide-x" aria-label="关闭" :disabled="busyName !== null" @click="close" />
        </div>
      </template>
      <template #body>
        <div class="space-y-2 px-4 py-4 text-[12.5px] text-[var(--app-text-2)]">
          <p>
            确认{{ actionConfirm ? ACTION_LABELS[actionConfirm.action] : '' }}
            <span class="font-mono text-[var(--app-text)]">{{ actionConfirm?.item.name }}</span>
            吗？
          </p>
          <p v-if="actionConfirm && isCritical(actionConfirm.item)" class="text-[var(--app-warn)]">
            这是关键系统服务，操作可能影响网络或远程登录，请确认已保留带外控制台。
          </p>
        </div>
      </template>
      <template #footer>
        <div class="flex w-full items-center justify-end gap-2">
          <UButton color="neutral" variant="ghost" :disabled="busyName !== null" @click="actionConfirm = null">取消</UButton>
          <UButton
            color="primary"
            icon="i-lucide-check"
            :loading="busyName !== null"
            @click="actionConfirm && executeAction(actionConfirm.item, actionConfirm.action)"
          >
            确认{{ actionConfirm ? ACTION_LABELS[actionConfirm.action] : '' }}
          </UButton>
        </div>
      </template>
    </UModal>

    <!-- Runlevels -->
    <UModal
      v-model:open="runlevelsOpen"
      :ui="{
        content: 'w-[92vw] max-w-[440px] overflow-hidden p-0',
        header: 'p-0',
        body: 'p-0',
        footer: 'border-t border-[var(--app-line)] px-4 py-3',
      }"
    >
      <template #header="{ close }">
        <div class="flex w-full items-center justify-between border-b border-[var(--app-line)] py-3 pl-4 pr-2">
          <h2 class="text-[14px] font-semibold text-[var(--app-text)]">开机启动运行级别</h2>
          <UButton color="neutral" variant="ghost" square size="sm" icon="i-lucide-x" aria-label="关闭" :disabled="runlevelsSaving" @click="close" />
        </div>
      </template>
      <template #body>
        <div class="space-y-3 px-4 py-4">
          <p class="text-[12px] text-[var(--app-text-2)]">
            服务 <span class="font-mono text-[var(--app-text)]">{{ runlevelsTarget?.name }}</span> 将在以下运行级别开机时启动。
          </p>
          <div class="space-y-2">
            <label v-for="level in EDITABLE_RUNLEVELS" :key="level" class="flex items-center justify-between gap-3 text-[12.5px] text-[var(--app-text-2)]">
              <span class="font-mono">{{ level }}</span>
              <input
                type="checkbox"
                class="size-4 accent-[var(--app-accent)]"
                :checked="runlevelsDraft.includes(level)"
                :disabled="runlevelsSaving"
                @change="toggleRunlevel(level, ($event.target as HTMLInputElement).checked)"
              />
            </label>
          </div>
          <p v-if="runlevelsDraft.includes('boot')" class="text-[11.5px] text-[var(--app-warn)]">
            加入 boot 运行级别后，该服务会在系统启动早期运行，请确认配置正确。
          </p>
          <p v-if="runlevelsError" class="break-words rounded-[4px] border border-[var(--app-line)] bg-[var(--app-danger-soft)] px-3 py-2 font-mono text-[11px] text-[var(--app-danger)]">{{ runlevelsError }}</p>
        </div>
      </template>
      <template #footer>
        <div class="flex w-full items-center justify-end gap-2">
          <UButton color="neutral" variant="ghost" :disabled="runlevelsSaving" @click="runlevelsTarget = null">取消</UButton>
          <UButton color="primary" icon="i-lucide-check" :loading="runlevelsSaving" :disabled="!canWrite" @click="saveRunlevels">保存</UButton>
        </div>
      </template>
    </UModal>

    <!-- Create / edit custom -->
    <UModal
      v-model:open="customModalOpen"
      :ui="{
        content: 'w-[92vw] max-w-[560px] overflow-hidden p-0',
        header: 'p-0',
        body: 'p-0',
        footer: 'border-t border-[var(--app-line)] px-4 py-3',
      }"
    >
      <template #header="{ close }">
        <div class="flex w-full items-center justify-between border-b border-[var(--app-line)] py-3 pl-4 pr-2">
          <h2 class="text-[14px] font-semibold text-[var(--app-text)]">{{ editingName ? '编辑守护进程' : '新建守护进程' }}</h2>
          <UButton color="neutral" variant="ghost" square size="sm" icon="i-lucide-x" aria-label="关闭" :disabled="customSaving" @click="close" />
        </div>
      </template>
      <template #body>
        <div class="max-h-[62vh] space-y-3.5 overflow-y-auto px-4 py-4">
          <div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <label class="block">
              <span class="field-label mb-1.5 block">名称（生成 xekipanel-&lt;名称&gt; 服务）</span>
              <input v-model="customForm.name" class="field-input font-mono text-[12px]" type="text" placeholder="worker" :disabled="customSaving || Boolean(editingName)" />
            </label>
            <label class="block">
              <span class="field-label mb-1.5 block">运行用户</span>
              <input v-model="customForm.user" class="field-input font-mono text-[12px]" type="text" placeholder="root" :disabled="customSaving" />
            </label>
          </div>
          <label class="block">
            <span class="field-label mb-1.5 block">描述</span>
            <input v-model="customForm.description" class="field-input text-[12px]" type="text" placeholder="可选" :disabled="customSaving" />
          </label>
          <label class="block">
            <span class="field-label mb-1.5 block">启动命令（绝对路径）</span>
            <input v-model="customForm.command" class="field-input font-mono text-[12px]" type="text" placeholder="/usr/bin/myapp" :disabled="customSaving" />
          </label>
          <label class="block">
            <span class="field-label mb-1.5 block">启动参数（每行一个，空行忽略）</span>
            <textarea v-model="argsText" class="field-input font-mono text-[12px]" rows="3" placeholder="--port=8080&#10;-c&#10;config value" :disabled="customSaving" />
          </label>
          <div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <label class="block">
              <span class="field-label mb-1.5 block">工作目录（可选）</span>
              <input v-model="customForm.workingDirectory" class="field-input font-mono text-[12px]" type="text" placeholder="/srv/myapp" :disabled="customSaving" />
            </label>
            <label class="block">
              <span class="field-label mb-1.5 block">重启延迟（秒）</span>
              <input v-model.number="customForm.restartDelaySeconds" class="field-input font-mono text-[12px]" type="number" min="1" max="60" step="1" :disabled="customSaving || !customForm.autoRestart" />
            </label>
          </div>
          <label class="block">
            <span class="field-label mb-1.5 block">环境变量（每行一个 KEY=VALUE）</span>
            <textarea v-model="envText" class="field-input font-mono text-[12px]" rows="3" placeholder="APP_ENV=production" :disabled="customSaving" />
          </label>
          <div class="flex items-center justify-between gap-3 rounded-[4px] border border-[var(--app-line)] px-3 py-2.5">
            <span class="text-[12.5px] text-[var(--app-text-2)]">
              自动重启
              <span v-if="!overview?.superviseDaemon" class="block text-[11px] text-[var(--app-text-3)]">节点缺少 supervise-daemon，此选项不可用</span>
            </span>
            <ToggleSwitch v-model="customForm.autoRestart" :disabled="customSaving || !overview?.superviseDaemon" label="自动重启" />
          </div>
          <p class="text-[11.5px] text-[var(--app-text-3)]">
            保存后将生成 OpenRC 服务并立即加入 default 运行级别启动；运行中的服务更新后会自动重启。命令将以 exec 方式直接运行，不经过 shell。
          </p>
          <p v-if="customError" class="break-words rounded-[4px] border border-[var(--app-line)] bg-[var(--app-danger-soft)] px-3 py-2 font-mono text-[11px] text-[var(--app-danger)]">{{ customError }}</p>
        </div>
      </template>
      <template #footer>
        <div class="flex w-full items-center justify-end gap-2">
          <UButton color="neutral" variant="ghost" :disabled="customSaving" @click="customModalOpen = false">取消</UButton>
          <UButton color="primary" icon="i-lucide-check" :loading="customSaving" :disabled="!canWrite" @click="saveCustom">
            {{ editingName ? '保存更改' : '创建并启动' }}
          </UButton>
        </div>
      </template>
    </UModal>

    <!-- Delete custom -->
    <UModal
      v-model:open="deleteOpen"
      :ui="{
        content: 'w-[92vw] max-w-[440px] overflow-hidden p-0',
        header: 'p-0',
        body: 'p-0',
        footer: 'border-t border-[var(--app-line)] px-4 py-3',
      }"
    >
      <template #header="{ close }">
        <div class="flex w-full items-center justify-between border-b border-[var(--app-line)] py-3 pl-4 pr-2">
          <h2 class="text-[14px] font-semibold text-[var(--app-text)]">删除守护进程</h2>
          <UButton color="neutral" variant="ghost" square size="sm" icon="i-lucide-x" aria-label="关闭" :disabled="busyName !== null" @click="close" />
        </div>
      </template>
      <template #body>
        <div class="space-y-2 px-4 py-4 text-[12.5px] text-[var(--app-text-2)]">
          <p>
            确认删除自定义守护进程
            <span class="font-mono text-[var(--app-text)]">{{ deleteTarget?.name }}</span>
            吗？服务将被停止并从所有运行级别移除，生成的服务脚本与日志一并删除，此操作不可恢复。
          </p>
          <p v-if="deleteError" class="break-words rounded-[4px] border border-[var(--app-line)] bg-[var(--app-danger-soft)] px-3 py-2 font-mono text-[11px] text-[var(--app-danger)]">{{ deleteError }}</p>
        </div>
      </template>
      <template #footer>
        <div class="flex w-full items-center justify-end gap-2">
          <UButton color="neutral" variant="ghost" :disabled="busyName !== null" @click="deleteTarget = null">取消</UButton>
          <UButton color="error" icon="i-lucide-trash-2" :loading="busyName !== null" @click="confirmDelete">确认删除</UButton>
        </div>
      </template>
    </UModal>

    <!-- Logs -->
    <UModal
      v-model:open="logsModalOpen"
      :ui="{
        content: 'w-[92vw] max-w-[760px] overflow-hidden p-0',
        header: 'p-0',
        body: 'p-0',
        footer: 'border-t border-[var(--app-line)] px-4 py-3',
      }"
    >
      <template #header="{ close }">
        <div class="flex w-full items-center justify-between border-b border-[var(--app-line)] py-3 pl-4 pr-2">
          <h2 class="text-[14px] font-semibold text-[var(--app-text)]">日志 · {{ logsName }}</h2>
          <UButton color="neutral" variant="ghost" square size="sm" icon="i-lucide-x" aria-label="关闭" @click="close" />
        </div>
      </template>
      <template #body>
        <div class="space-y-2 px-4 py-4">
          <p class="font-mono text-[11px] text-[var(--app-text-3)]">
            {{ logsPath }} · {{ formatBytes(logsSize) }}<span v-if="logsTruncated"> · 仅显示尾部部分</span>
          </p>
          <div v-if="logsLoading" class="flex items-center justify-center py-10 text-[12px] text-[var(--app-text-3)]">加载中</div>
          <p v-else-if="logsError" class="text-[12px] text-[var(--app-danger)]">{{ logsError }}</p>
          <pre v-else class="max-h-[50vh] overflow-auto whitespace-pre-wrap break-all rounded-[4px] border border-[var(--app-line)] bg-[var(--app-panel-2)] p-3 font-mono text-[11px] leading-relaxed text-[var(--app-text)]">{{ logsContent || '（日志为空）' }}</pre>
          <p class="text-[11px] text-[var(--app-text-3)]">日志暂未自动轮转，请定期在节点上检查该文件大小。</p>
        </div>
      </template>
      <template #footer>
        <div class="flex w-full items-center justify-end gap-2">
          <UButton color="neutral" variant="outline" icon="i-lucide-rotate-cw" :loading="logsLoading" @click="logsName && openLogs({ name: '', description: '', status: 'unknown', source: 'custom', runlevels: [], customName: logsName } as ServiceItem)">刷新</UButton>
          <UButton color="primary" @click="logsModalOpen = false">关闭</UButton>
        </div>
      </template>
    </UModal>
  </div>
</template>
