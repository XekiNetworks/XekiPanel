<script setup lang="ts">
import type { ScheduledTask, TaskExecution, TaskExecutionStatus } from '@xekipanel/protocol';
import { useIntervalFn } from '@vueuse/core';
import { computed, onMounted, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { api } from '@/api';
import TaskModal from '@/components/TaskModal.vue';
import ToggleSwitch from '@/components/ToggleSwitch.vue';
import { useNodesStore } from '@/stores/nodes';
import { formatDateTime } from '@/utils/format';

const route = useRoute();
const router = useRouter();
const nodesStore = useNodesStore();

const nodeId = computed(() => String(route.params.nodeId ?? ''));
const node = computed(() => nodesStore.nodeById(nodeId.value));
const online = computed(() => node.value?.status === 'online');

const tasks = ref<ScheduledTask[]>([]);
const tasksLoading = ref(false);
const tasksError = ref('');
const selectedTaskId = ref<string | null>(null);
const executions = ref<TaskExecution[]>([]);
const execLoading = ref(false);
const execError = ref('');
const expandedExecutionId = ref<string | null>(null);
const runningTaskId = ref<string | null>(null);
const togglingTaskId = ref<string | null>(null);
const pageError = ref('');

const taskModalOpen = ref(false);
const editingTask = ref<ScheduledTask | null>(null);
const deleteTarget = ref<ScheduledTask | null>(null);
const deleteError = ref('');
const deleting = ref(false);
const deleteOpen = computed({
  get: () => deleteTarget.value !== null,
  set: (value: boolean) => {
    if (!value && !deleting.value) deleteTarget.value = null;
  },
});

let tasksSeq = 0;
let execSeq = 0;

const selectedTask = computed(() => tasks.value.find((task) => task.id === selectedTaskId.value) ?? null);
const taskMenuItems = (task: ScheduledTask) => [
  [
    { label: '编辑', icon: 'i-lucide-pencil', onSelect: () => openEdit(task) },
    { label: '删除', icon: 'i-lucide-trash-2', onSelect: () => askDelete(task) },
  ],
];

function statusLabel(status: TaskExecutionStatus): string {
  switch (status) {
    case 'success':
      return '成功';
    case 'failed':
      return '失败';
    case 'timeout':
      return '超时';
    case 'skipped':
      return '跳过';
    default:
      return '异常';
  }
}

function statusColor(status: TaskExecutionStatus): string {
  switch (status) {
    case 'success':
      return 'var(--app-accent)';
    case 'timeout':
      return 'var(--app-warn)';
    case 'failed':
    case 'error':
      return 'var(--app-danger)';
    default:
      return 'var(--app-text-3)';
  }
}

function formatDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return '--';
  if (ms < 1000) return `${Math.round(ms)}ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(ms < 10_000 ? 2 : 1)}s`;
  return `${Math.floor(ms / 60_000)}m ${Math.floor((ms % 60_000) / 1000)}s`;
}

function errorText(error: unknown, fallback: string): string {
  return error instanceof Error ? error.message : fallback;
}

async function loadExecutions(taskId: string | null, silent = false, preserveExpanded = false) {
  if (!taskId) {
    execSeq += 1;
    executions.value = [];
    execError.value = '';
    expandedExecutionId.value = null;
    execLoading.value = false;
    return;
  }
  const seq = ++execSeq;
  if (!silent) execLoading.value = true;
  try {
    const result = await api.listTaskExecutions(taskId, 50);
    if (seq !== execSeq || taskId !== selectedTaskId.value) return;
    executions.value = result.executions;
    execError.value = '';
    if (!preserveExpanded) expandedExecutionId.value = result.executions[0]?.id ?? null;
    else if (expandedExecutionId.value && !result.executions.some((item) => item.id === expandedExecutionId.value)) {
      expandedExecutionId.value = result.executions[0]?.id ?? null;
    }
  } catch (error) {
    if (seq !== execSeq) return;
    execError.value = errorText(error, '执行记录加载失败');
  } finally {
    if (seq === execSeq) execLoading.value = false;
  }
}

async function loadTasks(silent = false) {
  const id = nodeId.value;
  const seq = ++tasksSeq;
  if (!silent) tasksLoading.value = true;
  try {
    const result = await api.listTasks(id);
    if (seq !== tasksSeq || id !== nodeId.value) return;
    tasks.value = result.tasks;
    tasksError.value = '';
    const selectedExists = selectedTaskId.value !== null && result.tasks.some((task) => task.id === selectedTaskId.value);
    if (!selectedExists) {
      selectedTaskId.value = result.tasks[0]?.id ?? null;
      await loadExecutions(selectedTaskId.value, silent, false);
    } else if (silent) {
      await loadExecutions(selectedTaskId.value, true, true);
    }
  } catch (error) {
    if (seq !== tasksSeq) return;
    tasksError.value = errorText(error, '计划任务加载失败');
  } finally {
    if (seq === tasksSeq) tasksLoading.value = false;
  }
}

function selectTask(task: ScheduledTask) {
  if (selectedTaskId.value === task.id) return;
  selectedTaskId.value = task.id;
  expandedExecutionId.value = null;
  pageError.value = '';
  void loadExecutions(task.id, false, false);
}

function openCreate() {
  editingTask.value = null;
  taskModalOpen.value = true;
}

function openEdit(task: ScheduledTask) {
  editingTask.value = task;
  taskModalOpen.value = true;
}

async function onSaved() {
  await loadTasks(false);
}

async function toggleTask(task: ScheduledTask) {
  if (togglingTaskId.value) return;
  pageError.value = '';
  togglingTaskId.value = task.id;
  try {
    const result = await api.updateTask(task.id, { enabled: !task.enabled });
    const index = tasks.value.findIndex((item) => item.id === task.id);
    if (index >= 0) tasks.value[index] = result.task;
  } catch (error) {
    pageError.value = errorText(error, '更新任务状态失败');
  } finally {
    togglingTaskId.value = null;
  }
}

async function runNow(task: ScheduledTask) {
  if (runningTaskId.value || !online.value) return;
  pageError.value = '';
  runningTaskId.value = task.id;
  try {
    const selectedChanged = selectedTaskId.value !== task.id;
    if (selectedChanged) {
      selectedTaskId.value = task.id;
      expandedExecutionId.value = null;
    }
    const result = await api.runTask(task.id, task.timeoutSeconds);
    expandedExecutionId.value = result.execution.id;
    await loadTasks(true);
    selectedTaskId.value = task.id;
    expandedExecutionId.value = result.execution.id;
    await loadExecutions(task.id, true, true);
  } catch (error) {
    pageError.value = errorText(error, '执行任务失败');
  } finally {
    runningTaskId.value = null;
  }
}

function askDelete(task: ScheduledTask) {
  deleteError.value = '';
  deleteTarget.value = task;
}

async function confirmDelete() {
  const target = deleteTarget.value;
  if (!target || deleting.value) return;
  deleting.value = true;
  deleteError.value = '';
  try {
    await api.deleteTask(target.id);
    deleteTarget.value = null;
    if (selectedTaskId.value === target.id) {
      selectedTaskId.value = null;
      expandedExecutionId.value = null;
      executions.value = [];
    }
    await loadTasks(false);
  } catch (error) {
    deleteError.value = errorText(error, '删除任务失败');
  } finally {
    deleting.value = false;
  }
}

function toggleExpanded(execution: TaskExecution) {
  expandedExecutionId.value = expandedExecutionId.value === execution.id ? null : execution.id;
}

function resetForNode() {
  tasksSeq += 1;
  execSeq += 1;
  tasks.value = [];
  executions.value = [];
  selectedTaskId.value = null;
  expandedExecutionId.value = null;
  tasksError.value = '';
  execError.value = '';
  pageError.value = '';
  tasksLoading.value = false;
  execLoading.value = false;
  runningTaskId.value = null;
  togglingTaskId.value = null;
  taskModalOpen.value = false;
  deleteTarget.value = null;
}

watch(nodeId, () => {
  resetForNode();
  void loadTasks(false);
});

useIntervalFn(
  () => {
    if (document.visibilityState !== 'visible' || !node.value) return;
    if (runningTaskId.value) return;
    void loadTasks(true);
  },
  8000,
);

onMounted(() => {
  void loadTasks(false);
});
</script>

<template>
  <div class="mx-auto max-w-[1680px] px-4 py-5 sm:px-6">
    <div class="mb-4 flex flex-wrap items-center gap-2">
      <h1 class="page-title">计划任务</h1>
      <span class="hidden items-center gap-1.5 sm:inline-flex">
        <span class="status-dot" :data-online="online" />
        <span class="font-mono text-[11px] text-[var(--app-text-3)]">{{ node?.name ?? '--' }}</span>
      </span>
      <div class="ml-auto flex items-center gap-1.5">
        <UTooltip text="刷新">
          <UButton color="neutral" variant="outline" square icon="i-lucide-refresh-cw" :loading="tasksLoading" :disabled="!node" aria-label="刷新" @click="loadTasks(false)" />
        </UTooltip>
        <UButton color="primary" icon="i-lucide-plus" :disabled="!node" @click="openCreate">新建任务</UButton>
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

    <div v-else class="grid grid-cols-1 items-start gap-4 xl:grid-cols-[minmax(0,1.18fr)_minmax(0,1fr)]">
      <section class="panel overflow-hidden">
        <div class="flex h-11 items-center gap-2 border-b border-[var(--app-line)] px-3.5">
          <h2 class="section-title">任务</h2>
          <span class="font-mono text-[10.5px] text-[var(--app-text-3)]">{{ tasks.length }}</span>
          <span v-if="node && !online" class="ml-auto font-mono text-[10.5px] text-[var(--app-text-3)]">节点离线</span>
        </div>

        <div v-if="tasksLoading && tasks.length === 0" class="flex items-center justify-center py-20 text-[12px] text-[var(--app-text-3)]">加载中</div>
        <div v-else-if="tasksError && tasks.length === 0" class="flex flex-col items-center justify-center gap-3 py-20">
          <p class="max-w-[420px] text-center text-[12.5px] text-[var(--app-text-2)]">{{ tasksError }}</p>
          <UButton color="neutral" variant="outline" @click="loadTasks(false)">重试</UButton>
        </div>
        <div v-else-if="tasks.length === 0" class="flex flex-col items-center justify-center gap-3 py-20">
          <UIcon name="i-lucide-clock" class="size-6 text-[var(--app-text-3)]" />
          <p class="text-[13px] text-[var(--app-text-2)]">暂无计划任务</p>
          <UButton color="primary" icon="i-lucide-plus" :disabled="!node" @click="openCreate">新建任务</UButton>
        </div>
        <div v-else class="divide-y divide-[var(--app-line)]">
          <div
            v-for="task in tasks"
            :key="task.id"
            class="cursor-pointer px-3.5 py-3 transition-colors duration-150"
            :class="
              selectedTaskId === task.id
                ? 'bg-[var(--app-panel-2)] shadow-[inset_2px_0_0_var(--app-accent)]'
                : 'hover:bg-[color-mix(in_srgb,var(--app-panel-2)_60%,transparent)]'
            "
            @click="selectTask(task)"
          >
            <div class="flex items-start gap-2">
              <div class="min-w-0 flex-1">
                <div class="flex flex-wrap items-center gap-1.5">
                  <span class="truncate text-[13px] font-medium text-[var(--app-text)]">{{ task.name }}</span>
                  <span class="chip shrink-0">{{ task.kind === 'shell' ? 'Shell' : 'URL 拨测' }}</span>
                </div>
                <p class="mt-1 truncate font-mono text-[10.5px] text-[var(--app-text-3)]">
                  <span class="text-[var(--app-text-2)]">{{ task.cronExpr }}</span>
                  · {{ task.enabled ? `下次 ${formatDateTime(task.nextRunAt)}` : '已停用' }}
                </p>
              </div>
              <div class="flex shrink-0 items-center gap-1.5" @click.stop>
                <ToggleSwitch
                  :model-value="task.enabled"
                  :loading="togglingTaskId === task.id"
                  :label="task.enabled ? '停用任务' : '启用任务'"
                  @update:model-value="toggleTask(task)"
                />
                <UTooltip :text="online ? '立即执行' : '节点离线'">
                  <UButton
                    color="neutral"
                    variant="outline"
                    size="xs"
                    icon="i-lucide-play"
                    :loading="runningTaskId === task.id"
                    :disabled="Boolean(runningTaskId) || !online"
                    @click="runNow(task)"
                  >
                    执行
                  </UButton>
                </UTooltip>
                <UDropdownMenu :items="taskMenuItems(task)" :ui="{ content: 'min-w-36' }">
                  <UButton color="neutral" variant="ghost" square size="xs" icon="i-lucide-ellipsis" aria-label="任务操作" :disabled="Boolean(runningTaskId)" />
                </UDropdownMenu>
              </div>
            </div>
            <div class="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-[10.5px] text-[var(--app-text-3)]">
              <span class="flex items-center gap-1.5">
                <span class="size-1.5 rounded-full" :style="{ backgroundColor: task.lastStatus ? statusColor(task.lastStatus) : 'var(--app-text-3)' }" />
                {{ task.lastStatus ? `上次 ${statusLabel(task.lastStatus)}` : '尚未执行' }}
              </span>
              <span v-if="task.lastRunAt" class="mono-value">{{ formatDateTime(task.lastRunAt) }}</span>
              <span v-if="task.kind === 'url'" class="max-w-[300px] truncate font-mono" :title="task.url">{{ task.url }}</span>
              <span class="mono-value">超时 {{ task.timeoutSeconds }}s</span>
            </div>
          </div>
        </div>
      </section>

      <section class="panel flex min-h-[360px] flex-col overflow-hidden">
        <div class="flex h-11 shrink-0 items-center gap-2 border-b border-[var(--app-line)] px-3.5">
          <h2 class="section-title">执行日志</h2>
          <span v-if="selectedTask" class="min-w-0 flex-1 truncate font-mono text-[10.5px] text-[var(--app-text-3)]">{{ selectedTask.name }}</span>
          <UButton
            class="ml-auto"
            color="neutral"
            variant="ghost"
            square
            size="xs"
            icon="i-lucide-refresh-cw"
            :loading="execLoading"
            :disabled="!selectedTask"
            aria-label="刷新执行日志"
            @click="selectedTaskId && loadExecutions(selectedTaskId, false, true)"
          />
        </div>

        <div class="min-h-0 flex-1 overflow-y-auto">
          <div v-if="!selectedTask" class="flex h-full min-h-[260px] items-center justify-center px-4 text-center text-[12px] text-[var(--app-text-3)]">
            {{ tasks.length === 0 ? '暂无任务' : '选择任务查看执行日志' }}
          </div>
          <div v-else-if="execLoading && executions.length === 0" class="flex min-h-[260px] items-center justify-center text-[12px] text-[var(--app-text-3)]">加载中</div>
          <div v-else-if="execError && executions.length === 0" class="flex min-h-[260px] flex-col items-center justify-center gap-2 px-4">
            <p class="text-[12px] text-[var(--app-text-2)]">{{ execError }}</p>
            <UButton color="neutral" variant="outline" size="xs" @click="selectedTaskId && loadExecutions(selectedTaskId, false, false)">重试</UButton>
          </div>
          <div v-else-if="executions.length === 0" class="flex min-h-[260px] flex-col items-center justify-center gap-2 px-4 text-[12px] text-[var(--app-text-3)]">
            <UIcon name="i-lucide-scroll-text" class="size-5" />
            <span>暂无执行记录</span>
          </div>
          <template v-else>
            <p v-if="execError" class="border-b border-[var(--app-line)] px-3.5 py-2 text-[11.5px] text-[var(--app-danger)]">{{ execError }}</p>
            <div v-for="execution in executions" :key="execution.id" class="border-b border-[var(--app-line)] last:border-b-0">
              <button
                type="button"
                class="flex w-full items-center gap-2.5 px-3.5 py-2.5 text-left transition-colors duration-150 hover:bg-[var(--app-panel-2)]"
                @click="toggleExpanded(execution)"
              >
                <span class="size-1.5 shrink-0 rounded-full" :style="{ backgroundColor: statusColor(execution.status) }" />
                <span class="w-[42px] shrink-0 text-[11.5px] font-medium text-[var(--app-text)]">{{ statusLabel(execution.status) }}</span>
                <span class="mono-value min-w-0 flex-1 truncate text-[10.5px] text-[var(--app-text-3)]">{{ formatDateTime(execution.startedAt) }}</span>
                <span class="chip shrink-0">{{ execution.trigger === 'manual' ? '手动' : '定时' }}</span>
                <span class="mono-value shrink-0 text-[10.5px] text-[var(--app-text-3)]">{{ formatDuration(execution.durationMs) }}</span>
                <span v-if="execution.exitCode !== null" class="mono-value hidden shrink-0 text-[10.5px] text-[var(--app-text-3)] sm:inline">exit {{ execution.exitCode }}</span>
                <UIcon :name="expandedExecutionId === execution.id ? 'i-lucide-chevron-down' : 'i-lucide-chevron-right'" class="size-3.5 shrink-0 text-[var(--app-text-3)]" />
              </button>
              <div v-if="expandedExecutionId === execution.id" class="border-t border-[var(--app-line)] bg-[var(--app-panel-2)] px-3.5 py-3">
                <p v-if="execution.error" class="mb-2 whitespace-pre-wrap break-words text-[11.5px] text-[var(--app-danger)]">{{ execution.error }}</p>
                <pre class="max-h-[340px] overflow-auto whitespace-pre-wrap break-words rounded-[4px] border border-[var(--app-line)] bg-[#0f1211] p-3 font-mono text-[11px] leading-[1.6] text-[#c8d0ca]">{{ execution.output || '（无输出）' }}</pre>
                <div class="mt-2 flex items-center justify-between gap-3 text-[10px] text-[var(--app-text-3)]">
                  <span class="font-mono">{{ execution.output.length }} 字符{{ execution.truncated ? ' · 输出已截断' : '' }}</span>
                  <span class="font-mono">#{{ execution.id.slice(0, 8) }}</span>
                </div>
              </div>
            </div>
          </template>
        </div>
      </section>
    </div>

    <TaskModal v-model:open="taskModalOpen" :node-id="nodeId" :task="editingTask" @saved="onSaved" />

    <UModal
      v-model:open="deleteOpen"
      :ui="{
        content: 'max-w-[440px] overflow-hidden p-0',
        header: 'p-0',
        body: 'p-0',
        footer: 'border-t border-[var(--app-line)] px-4 py-3',
      }"
    >
      <template #header="{ close }">
        <div class="flex w-full items-center justify-between border-b border-[var(--app-line)] py-3 pl-4 pr-2">
          <h2 class="text-[14px] font-semibold text-[var(--app-text)]">删除任务</h2>
          <UButton color="neutral" variant="ghost" square size="sm" icon="i-lucide-x" aria-label="关闭" :disabled="deleting" @click="close" />
        </div>
      </template>
      <template #body>
        <div class="space-y-2 px-4 py-4">
          <p class="text-[12.5px] leading-6 text-[var(--app-text)]">删除任务「{{ deleteTarget?.name }}」及其执行记录？</p>
          <p v-if="deleteError" class="text-[12px] text-[var(--app-danger)]">{{ deleteError }}</p>
        </div>
      </template>
      <template #footer>
        <div class="flex w-full items-center justify-end gap-2">
          <UButton color="neutral" variant="ghost" :disabled="deleting" @click="deleteOpen = false">取消</UButton>
          <UButton color="error" :loading="deleting" @click="confirmDelete">删除</UButton>
        </div>
      </template>
    </UModal>
  </div>
</template>
