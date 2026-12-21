<script setup lang="ts">
import type { RegistrationTokenCreated } from '@xekipanel/protocol';
import { computed, nextTick, reactive, ref, watch } from 'vue';
import { api } from '@/api';
import { formatDateTime } from '@/utils/format';

const props = defineProps<{ open: boolean }>();
const emit = defineEmits<{ 'update:open': [value: boolean] }>();

const isOpen = computed({
  get: () => props.open,
  set: (value: boolean) => emit('update:open', value),
});

const TTL_OPTIONS = [
  { value: 30, label: '30 分钟' },
  { value: 60, label: '1 小时' },
  { value: 360, label: '6 小时' },
  { value: 1440, label: '24 小时' },
];

const step = ref<'form' | 'command'>('form');
const submitting = ref(false);
const errorMessage = ref('');
const result = ref<RegistrationTokenCreated | null>(null);
const copied = ref(false);
const nameInput = ref<HTMLInputElement | null>(null);

const form = reactive({
  name: '',
  group: '',
  region: '',
  tags: '',
  ttlMinutes: 30,
});

let copyTimer: number | undefined;

function reset() {
  step.value = 'form';
  submitting.value = false;
  errorMessage.value = '';
  result.value = null;
  copied.value = false;
  form.name = '';
  form.group = '';
  form.region = '';
  form.tags = '';
  form.ttlMinutes = 30;
  if (copyTimer) window.clearTimeout(copyTimer);
}

watch(
  () => props.open,
  async (open) => {
    if (!open) return;
    reset();
    await nextTick();
    nameInput.value?.focus();
  },
);

async function submit() {
  if (submitting.value) return;
  errorMessage.value = '';
  const tags = [
    ...new Set(
      form.tags
        .split(/[,，]/)
        .map((tag) => tag.trim())
        .filter(Boolean),
    ),
  ];
  if (tags.length > 12) {
    errorMessage.value = '标签最多 12 个';
    return;
  }
  if (tags.some((tag) => tag.length > 32)) {
    errorMessage.value = '单个标签不能超过 32 个字符';
    return;
  }
  submitting.value = true;
  try {
    result.value = await api.createRegistrationToken({
      name: form.name.trim(),
      group: form.group.trim(),
      region: form.region.trim(),
      tags,
      ttlMinutes: form.ttlMinutes,
    });
    step.value = 'command';
  } catch (error) {
    errorMessage.value = error instanceof Error ? error.message : '生成安装命令失败';
  } finally {
    submitting.value = false;
  }
}

async function copyCommand() {
  if (!result.value) return;
  const text = result.value.installCommand;
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    const textarea = document.createElement('textarea');
    textarea.value = text;
    textarea.style.position = 'fixed';
    textarea.style.opacity = '0';
    document.body.appendChild(textarea);
    textarea.select();
    document.execCommand('copy');
    textarea.remove();
  }
  copied.value = true;
  if (copyTimer) window.clearTimeout(copyTimer);
  copyTimer = window.setTimeout(() => {
    copied.value = false;
  }, 2000);
}
</script>

<template>
  <UModal
    v-model:open="isOpen"
    :ui="{
      content: 'max-w-[540px] overflow-hidden p-0',
      header: 'p-0',
      body: 'p-0',
      footer: 'border-t border-[var(--app-line)] px-4 py-3',
    }"
  >
    <template #header="{ close }">
      <div class="flex w-full items-center justify-between border-b border-[var(--app-line)] py-3 pl-4 pr-2">
        <h2 class="text-[14px] font-semibold text-[var(--app-text)]">{{ step === 'form' ? '添加节点' : '安装命令' }}</h2>
        <UButton color="neutral" variant="ghost" square size="sm" icon="i-lucide-x" aria-label="关闭" @click="close" />
      </div>
    </template>

    <template #body>
      <div
        v-if="step === 'form'"
        v-motion
        :initial="{ opacity: 0, y: 4 }"
        :enter="{ opacity: 1, y: 0, transition: { duration: 180, ease: 'easeOut' } }"
        class="space-y-4 px-4 py-4"
      >
        <div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <label class="block sm:col-span-2">
            <span class="field-label mb-1.5 block">名称</span>
            <input ref="nameInput" v-model="form.name" class="field-input" maxlength="120" placeholder="留空则使用主机名" />
          </label>
          <label class="block">
            <span class="field-label mb-1.5 block">分组</span>
            <input v-model="form.group" class="field-input" maxlength="64" placeholder="production" />
          </label>
          <label class="block">
            <span class="field-label mb-1.5 block">地区</span>
            <input v-model="form.region" class="field-input" maxlength="64" placeholder="上海" />
          </label>
          <label class="block sm:col-span-2">
            <span class="field-label mb-1.5 block">标签</span>
            <input v-model="form.tags" class="field-input" placeholder="web, nginx（逗号分隔）" />
          </label>
          <label class="block">
            <span class="field-label mb-1.5 block">令牌有效期</span>
            <select v-model.number="form.ttlMinutes" class="field-input">
              <option v-for="option in TTL_OPTIONS" :key="option.value" :value="option.value">{{ option.label }}</option>
            </select>
          </label>
        </div>
        <p v-if="errorMessage" class="text-[12px] text-[var(--app-danger)]">{{ errorMessage }}</p>
      </div>

      <div
        v-else-if="result"
        v-motion
        :initial="{ opacity: 0, y: 4 }"
        :enter="{ opacity: 1, y: 0, transition: { duration: 180, ease: 'easeOut' } }"
        class="space-y-3 px-4 py-4"
      >
        <div class="flex items-center justify-between gap-2">
          <span class="field-label">在目标 Linux 服务器以 root 执行</span>
          <span class="font-mono text-[10px] text-[var(--app-text-3)]">{{ formatDateTime(result.expiresAt) }} 前有效</span>
        </div>
        <pre class="max-h-40 overflow-auto whitespace-pre-wrap break-all rounded-[4px] border border-[var(--app-line)] bg-[var(--app-panel-2)] p-3 font-mono text-[11.5px] leading-relaxed text-[var(--app-text)]">{{ result.installCommand }}</pre>
        <div class="flex items-center gap-2 text-[11px] text-[var(--app-text-3)]">
          <UIcon name="i-lucide-circle-check" class="size-3.5 text-[var(--app-accent)]" />
          <span>一次性令牌，安装后自动注册为节点并启动 Agent 服务（systemd 或 OpenRC）</span>
        </div>
      </div>
    </template>

    <template #footer>
      <div v-if="step === 'form'" class="flex w-full items-center justify-end gap-2">
        <UButton color="neutral" variant="ghost" @click="isOpen = false">取消</UButton>
        <UButton color="primary" icon="i-lucide-arrow-right" :loading="submitting" @click="submit">生成命令</UButton>
      </div>
      <div v-else class="flex w-full items-center justify-end gap-2">
        <UButton
          color="neutral"
          variant="outline"
          :icon="copied ? 'i-lucide-check' : 'i-lucide-copy'"
          @click="copyCommand"
        >
          {{ copied ? '已复制' : '复制命令' }}
        </UButton>
        <UButton color="primary" @click="isOpen = false">完成</UButton>
      </div>
    </template>
  </UModal>
</template>
