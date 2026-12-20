<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { api } from '@/api';

type PromptMode = 'pull' | 'network' | 'volume';

const props = defineProps<{ open: boolean; nodeId: string; mode: PromptMode }>();
const emit = defineEmits<{ 'update:open': [value: boolean]; done: [] }>();

const isOpen = computed({
  get: () => props.open,
  set: (value: boolean) => emit('update:open', value),
});

const TITLES: Record<PromptMode, string> = { pull: '拉取镜像', network: '新建网络', volume: '新建卷' };
const title = computed(() => TITLES[props.mode]);

const name = ref('');
const driver = ref('bridge');
const internal = ref(false);
const submitting = ref(false);
const errorMessage = ref('');

watch(
  () => props.open,
  (open) => {
    if (!open) return;
    name.value = '';
    driver.value = props.mode === 'volume' ? 'local' : 'bridge';
    internal.value = false;
    submitting.value = false;
    errorMessage.value = '';
  },
);

const canSubmit = computed(() => {
  const value = name.value.trim();
  if (!value) return false;
  if (props.mode === 'pull') return value.length <= 512;
  return /^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/.test(value);
});

async function submit() {
  if (!canSubmit.value || submitting.value) return;
  submitting.value = true;
  errorMessage.value = '';
  try {
    if (props.mode === 'pull') {
      await api.pullDockerImage(props.nodeId, { ref: name.value.trim() });
    } else if (props.mode === 'network') {
      await api.createDockerNetwork(props.nodeId, {
        name: name.value.trim(),
        driver: driver.value as 'bridge' | 'overlay' | 'macvlan' | 'ipvlan',
        internal: internal.value,
      });
    } else {
      await api.createDockerVolume(props.nodeId, { name: name.value.trim(), driver: driver.value.trim() || 'local' });
    }
    emit('done');
    isOpen.value = false;
  } catch (error) {
    errorMessage.value = error instanceof Error ? error.message : '操作失败';
  } finally {
    submitting.value = false;
  }
}
</script>

<template>
  <UModal
    v-model:open="isOpen"
    :ui="{
      content: 'max-w-[480px] overflow-hidden p-0',
      header: 'p-0',
      body: 'p-0',
      footer: 'border-t border-[var(--app-line)] px-4 py-3',
    }"
  >
    <template #header="{ close }">
      <div class="flex w-full items-center justify-between border-b border-[var(--app-line)] py-3 pl-4 pr-2">
        <h2 class="text-[14px] font-semibold text-[var(--app-text)]">{{ title }}</h2>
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
        <label class="block">
          <span class="field-label mb-1.5 block">{{ mode === 'pull' ? '镜像名称' : '名称' }}</span>
          <input
            v-model="name"
            class="field-input"
            :class="mode === 'pull' ? 'font-mono text-[12px]' : ''"
            maxlength="512"
            :placeholder="mode === 'pull' ? 'nginx:alpine' : mode === 'network' ? 'app-net' : 'app-data'"
            autofocus
            @keydown.enter.prevent="submit"
          />
        </label>

        <template v-if="mode === 'network'">
          <label class="block">
            <span class="field-label mb-1.5 block">驱动</span>
            <select v-model="driver" class="field-input">
              <option value="bridge">bridge</option>
              <option value="overlay">overlay</option>
              <option value="macvlan">macvlan</option>
              <option value="ipvlan">ipvlan</option>
            </select>
          </label>
          <label class="flex cursor-pointer items-center gap-2 text-[12px] text-[var(--app-text-2)]">
            <input v-model="internal" type="checkbox" class="size-3.5 accent-[var(--app-accent)]" />
            内部网络（禁止外部访问）
          </label>
        </template>

        <label v-if="mode === 'volume'" class="block">
          <span class="field-label mb-1.5 block">驱动</span>
          <input v-model="driver" class="field-input font-mono text-[12px]" maxlength="64" placeholder="local" />
        </label>

        <p v-if="errorMessage" class="break-words text-[12px] text-[var(--app-danger)]">{{ errorMessage }}</p>
        <p v-if="mode === 'pull' && submitting" class="text-[11.5px] text-[var(--app-text-3)]">正在拉取镜像，可能需要数分钟…</p>
      </div>
    </template>

    <template #footer>
      <div class="flex w-full items-center justify-end gap-2">
        <UButton color="neutral" variant="ghost" :disabled="submitting" @click="isOpen = false">取消</UButton>
        <UButton color="primary" :loading="submitting" :disabled="!canSubmit" @click="submit">{{ submitting && mode === 'pull' ? '拉取中' : title }}</UButton>
      </div>
    </template>
  </UModal>
</template>
