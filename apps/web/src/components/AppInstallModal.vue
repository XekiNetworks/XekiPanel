<script setup lang="ts">
import type { AppCatalogItem, AppParam } from '@xekipanel/protocol';
import { computed, reactive, ref, watch } from 'vue';
import { api } from '@/api';

const props = defineProps<{ open: boolean; nodeId: string; nodeName: string; item: AppCatalogItem | null }>();
const emit = defineEmits<{ 'update:open': [value: boolean]; done: [] }>();

const isOpen = computed({
  get: () => props.open,
  set: (value: boolean) => emit('update:open', value),
});

const projectName = ref('');
const values = reactive<Record<string, string | number>>({});
const submitting = ref(false);
const errorMessage = ref('');

const projectValid = computed(() => /^[a-z0-9][a-z0-9_-]{0,62}$/.test(projectName.value.trim()));

function defaultFor(param: AppParam): string | number {
  if (param.default !== undefined) return param.default;
  if (param.type === 'select') return param.options?.[0]?.value ?? '';
  if (param.type === 'number' || param.type === 'port') return '';
  return '';
}

function initialize() {
  const item = props.item;
  submitting.value = false;
  errorMessage.value = '';
  projectName.value = item ? `app-${item.id}` : '';
  for (const key of Object.keys(values)) delete values[key];
  if (!item) return;
  for (const param of item.params) values[param.key] = defaultFor(param);
}

watch(
  () => [props.open, props.item?.id] as const,
  () => {
    if (props.open) initialize();
  },
  { immediate: true },
);

const canSubmit = computed(() => {
  const item = props.item;
  if (!item || submitting.value || !projectValid.value) return false;
  for (const param of item.params) {
    const value = values[param.key];
    if (param.type === 'number' || param.type === 'port') {
      if (value === '' || value === undefined || !Number.isInteger(Number(value))) return false;
      if (param.min !== undefined && Number(value) < param.min) return false;
      if (param.max !== undefined && Number(value) > param.max) return false;
    } else if (param.required && String(value ?? '').length === 0) {
      return false;
    }
  }
  return true;
});

async function submit() {
  const item = props.item;
  if (!item || !canSubmit.value) return;
  errorMessage.value = '';
  submitting.value = true;
  try {
    const params: Record<string, string | number> = {};
    for (const param of item.params) {
      const value = values[param.key];
      if (param.type === 'number' || param.type === 'port') params[param.key] = Number(value);
      else params[param.key] = String(value ?? '');
    }
    await api.installApp(props.nodeId, { appId: item.id, projectName: projectName.value.trim(), params });
    emit('done');
    isOpen.value = false;
  } catch (error) {
    errorMessage.value = error instanceof Error ? error.message : '应用安装失败';
  } finally {
    submitting.value = false;
  }
}

function placeholderFor(param: AppParam): string {
  if (param.placeholder) return param.placeholder;
  if (param.type === 'path') return '/opt/xekipanel/apps/app';
  if (param.type === 'password') return '输入密码';
  return '';
}
</script>

<template>
  <UModal
    v-model:open="isOpen"
    :ui="{
      content: 'flex max-h-[88vh] w-[94vw] max-w-[560px] flex-col overflow-hidden p-0',
      header: 'p-0',
      body: 'min-h-0 flex-1 overflow-y-auto p-0',
      footer: 'border-t border-[var(--app-line)] px-4 py-3',
    }"
  >
    <template #header="{ close }">
      <div class="flex w-full items-center justify-between border-b border-[var(--app-line)] py-3 pl-4 pr-2">
        <div class="flex min-w-0 items-center gap-2">
          <h2 class="truncate text-[14px] font-semibold text-[var(--app-text)]">安装 {{ item?.name ?? '' }}</h2>
          <span v-if="item" class="chip shrink-0">{{ item.category }}</span>
        </div>
        <UButton color="neutral" variant="ghost" square size="sm" icon="i-lucide-x" aria-label="关闭" :disabled="submitting" @click="close" />
      </div>
    </template>

    <template #body>
      <div
        v-motion
        :initial="{ opacity: 0, y: 4 }"
        :enter="{ opacity: 1, y: 0, transition: { duration: 180, ease: 'easeOut' } }"
        class="space-y-3.5 px-4 py-4"
      >
        <div class="flex items-center justify-between rounded-[6px] border border-[var(--app-line)] bg-[var(--app-panel-2)] px-3 py-2">
          <span class="text-[12px] text-[var(--app-text-3)]">目标节点</span>
          <span class="flex items-center gap-1.5 text-[12px] text-[var(--app-text)]">
            <span class="status-dot" :data-online="true" />
            {{ nodeName }}
          </span>
        </div>

        <label class="block">
          <span class="field-label mb-1.5 block">项目名</span>
          <input
            v-model="projectName"
            class="field-input font-mono text-[12px]"
            maxlength="63"
            spellcheck="false"
            :disabled="submitting"
            :class="projectName && !projectValid ? '!border-[var(--app-danger)]' : ''"
          />
        </label>

        <template v-if="item">
          <label v-for="param in item.params" :key="param.key" class="block">
            <span class="field-label mb-1.5 block">
              {{ param.label }}{{ param.required ? '' : '（可选）' }}
              <span v-if="param.type === 'port'" class="font-mono text-[10px] text-[var(--app-text-3)]">1-65535</span>
            </span>
            <select v-if="param.type === 'select'" v-model="values[param.key]" class="field-input text-[12px]" :disabled="submitting">
              <option v-for="option in param.options ?? []" :key="option.value" :value="option.value">{{ option.label }}</option>
            </select>
            <input
              v-else
              v-model="values[param.key]"
              :type="param.type === 'password' ? 'password' : param.type === 'number' || param.type === 'port' ? 'number' : 'text'"
              :min="param.type === 'port' ? 1 : param.min"
              :max="param.type === 'port' ? 65535 : param.max"
              class="field-input font-mono text-[12px]"
              :placeholder="placeholderFor(param)"
              :autocomplete="param.type === 'password' ? 'new-password' : 'off'"
              spellcheck="false"
              :disabled="submitting"
            />
          </label>
        </template>

        <p v-if="submitting" class="font-mono text-[10.5px] text-[var(--app-text-3)]">正在拉取镜像并执行 docker compose up -d…</p>
        <p v-if="errorMessage" class="max-h-[180px] overflow-y-auto whitespace-pre-wrap break-words rounded-[4px] border border-[var(--app-line)] bg-[var(--app-danger-soft)] px-3 py-2 font-mono text-[11px] leading-relaxed text-[var(--app-danger)]">{{ errorMessage }}</p>
      </div>
    </template>

    <template #footer>
      <div class="flex w-full items-center justify-end gap-2">
        <UButton color="neutral" variant="ghost" :disabled="submitting" @click="isOpen = false">取消</UButton>
        <UButton color="primary" icon="i-lucide-download" :loading="submitting" :disabled="!canSubmit" @click="submit">安装并启动</UButton>
      </div>
    </template>
  </UModal>
</template>
