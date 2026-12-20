<script setup lang="ts">
import type { ScheduledTask, TaskKind } from '@xekipanel/protocol';
import { computed, reactive, ref, watch } from 'vue';
import { api } from '@/api';
import ToggleSwitch from '@/components/ToggleSwitch.vue';

const props = defineProps<{ open: boolean; nodeId: string; task: ScheduledTask | null }>();
const emit = defineEmits<{ 'update:open': [value: boolean]; saved: [] }>();

const isOpen = computed({
  get: () => props.open,
  set: (value: boolean) => emit('update:open', value),
});

const SHELL_TEMPLATES = [
  { value: 'df -hT', label: '磁盘使用情况' },
  { value: 'logrotate -f /etc/logrotate.conf', label: '日志切割（logrotate）' },
  { value: 'sync; echo 3 > /proc/sys/vm/drop_caches', label: '清理系统缓存' },
  { value: 'find /tmp -type f -mtime +7 -delete', label: '清理 /tmp 中 7 天前的文件' },
  { value: 'journalctl --vacuum-time=7d', label: '清理 7 天前的 systemd 日志' },
];

const form = reactive({
  name: '',
  kind: 'shell' as TaskKind,
  cronExpr: '0 3 * * *',
  template: '',
  script: '',
  url: '',
  timeoutSeconds: 60,
  enabled: true,
});
const submitting = ref(false);
const errorMessage = ref('');

function reset() {
  const task = props.task;
  form.name = task?.name ?? '';
  form.kind = task?.kind ?? 'shell';
  form.cronExpr = task?.cronExpr ?? '0 3 * * *';
  form.template = '';
  form.script = task?.script ?? '';
  form.url = task?.url ?? '';
  form.timeoutSeconds = task?.timeoutSeconds ?? 60;
  form.enabled = task?.enabled ?? true;
  submitting.value = false;
  errorMessage.value = '';
}

watch(
  () => [props.open, props.task] as const,
  () => {
    if (props.open) reset();
  },
  { immediate: true },
);

function applyTemplate() {
  if (!form.template) return;
  form.script = form.template;
  form.template = '';
}

function setKind(kind: TaskKind) {
  form.kind = kind;
}

async function submit() {
  if (submitting.value) return;
  errorMessage.value = '';
  const name = form.name.trim();
  const cronExpr = form.cronExpr.trim().replace(/\s+/g, ' ');
  if (!name) {
    errorMessage.value = '请填写任务名称';
    return;
  }
  if (!cronExpr || cronExpr.split(' ').length !== 5) {
    errorMessage.value = 'Cron 表达式需要 5 个字段：分 时 日 月 周';
    return;
  }
  if (form.kind === 'shell' && !form.script.trim()) {
    errorMessage.value = '请填写 Shell 脚本';
    return;
  }
  if (form.kind === 'url' && !/^https?:\/\/[^\s]+$/i.test(form.url.trim())) {
    errorMessage.value = '请填写有效的 http(s) URL';
    return;
  }
  const timeoutSeconds = Number(form.timeoutSeconds);
  if (!Number.isInteger(timeoutSeconds) || timeoutSeconds < 1 || timeoutSeconds > 3600) {
    errorMessage.value = '超时时间需为 1–3600 秒的整数';
    return;
  }
  submitting.value = true;
  const payload = {
    name,
    kind: form.kind,
    cronExpr,
    script: form.kind === 'shell' ? form.script : '',
    url: form.kind === 'url' ? form.url.trim() : '',
    timeoutSeconds,
    enabled: form.enabled,
  };
  try {
    if (props.task) await api.updateTask(props.task.id, payload);
    else await api.createTask(props.nodeId, payload);
    emit('saved');
    isOpen.value = false;
  } catch (error) {
    errorMessage.value = error instanceof Error ? error.message : '保存任务失败';
  } finally {
    submitting.value = false;
  }
}
</script>

<template>
  <UModal
    :open="isOpen"
    :ui="{
      content: 'max-w-[640px] overflow-hidden p-0',
      header: 'p-0',
      body: 'p-0',
      footer: 'border-t border-[var(--app-line)] px-4 py-3',
    }"
    @update:open="(value: boolean) => { if (!submitting) isOpen = value; }"
  >
    <template #header="{ close }">
      <div class="flex w-full items-center justify-between border-b border-[var(--app-line)] py-3 pl-4 pr-2">
        <h2 class="text-[14px] font-semibold text-[var(--app-text)]">{{ task ? '编辑任务' : '新建任务' }}</h2>
        <UButton color="neutral" variant="ghost" square size="sm" icon="i-lucide-x" aria-label="关闭" :disabled="submitting" @click="close" />
      </div>
    </template>

    <template #body>
      <div
        v-motion
        :initial="{ opacity: 0, y: 4 }"
        :enter="{ opacity: 1, y: 0, transition: { duration: 180, ease: 'easeOut' } }"
        class="max-h-[68vh] space-y-3.5 overflow-y-auto px-4 py-4"
      >
        <div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <label class="block">
            <span class="field-label mb-1.5 block">任务名称</span>
            <input v-model="form.name" class="field-input" maxlength="80" placeholder="每日日志切割" :disabled="submitting" />
          </label>
          <div class="block">
            <span class="field-label mb-1.5 block">任务类型</span>
            <div class="segmented w-full">
              <button type="button" class="flex-1" :data-active="form.kind === 'shell'" :disabled="submitting" @click="setKind('shell')">Shell 脚本</button>
              <button type="button" class="flex-1" :data-active="form.kind === 'url'" :disabled="submitting" @click="setKind('url')">URL 拨测</button>
            </div>
          </div>
        </div>

        <label class="block">
          <span class="field-label mb-1.5 block">Cron 表达式</span>
          <input v-model="form.cronExpr" class="field-input font-mono text-[12px]" maxlength="100" placeholder="0 3 * * *" :disabled="submitting" spellcheck="false" />
          <span class="mt-1.5 block text-[10.5px] text-[var(--app-text-3)]">分 时 日 月 周 · 例如 */5 * * * *（每 5 分钟）、0 3 * * *（每天 03:00）、0 4 * * 0（每周日 04:00）</span>
        </label>

        <template v-if="form.kind === 'shell'">
          <label class="block">
            <span class="field-label mb-1.5 block">预设脚本</span>
            <select v-model="form.template" class="field-input" :disabled="submitting" @change="applyTemplate">
              <option value="">选择预设脚本（可选）</option>
              <option v-for="item in SHELL_TEMPLATES" :key="item.value" :value="item.value">{{ item.label }}</option>
            </select>
          </label>
          <label class="block">
            <span class="field-label mb-1.5 block">Shell 脚本</span>
            <textarea
              v-model="form.script"
              class="field-input h-[170px] resize-y py-2.5 font-mono text-[11.5px] leading-[1.6]"
              placeholder="#!/bin/bash&#10;echo task started"
              spellcheck="false"
              :disabled="submitting"
            />
          </label>
        </template>

        <label v-else class="block">
          <span class="field-label mb-1.5 block">URL</span>
          <input v-model="form.url" class="field-input font-mono text-[12px]" maxlength="2048" placeholder="https://example.com/health" :disabled="submitting" spellcheck="false" />
          <span class="mt-1.5 block text-[10.5px] text-[var(--app-text-3)]">状态码 200–399 视为可用，其余视为失败</span>
        </label>

        <div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <label class="block">
            <span class="field-label mb-1.5 block">超时（秒）</span>
            <input v-model.number="form.timeoutSeconds" type="number" min="1" max="3600" class="field-input font-mono text-[12px]" :disabled="submitting" />
          </label>
          <div class="flex items-end justify-between gap-3 pb-1.5">
            <span class="text-[12px] text-[var(--app-text-2)]">启用定时执行</span>
            <ToggleSwitch v-model="form.enabled" :disabled="submitting" label="启用定时执行" />
          </div>
        </div>

        <p v-if="errorMessage" class="break-words text-[12px] text-[var(--app-danger)]">{{ errorMessage }}</p>
      </div>
    </template>

    <template #footer>
      <div class="flex w-full items-center justify-end gap-2">
        <UButton color="neutral" variant="ghost" :disabled="submitting" @click="isOpen = false">取消</UButton>
        <UButton color="primary" icon="i-lucide-save" :loading="submitting" @click="submit">保存</UButton>
      </div>
    </template>
  </UModal>
</template>
