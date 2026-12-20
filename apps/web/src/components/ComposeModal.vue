<script setup lang="ts">
import type { DockerComposeProject } from '@xekipanel/protocol';
import { computed, ref, watch } from 'vue';
import { api } from '@/api';

const props = defineProps<{ open: boolean; nodeId: string; project: DockerComposeProject | null }>();
const emit = defineEmits<{ 'update:open': [value: boolean]; done: [] }>();

const isOpen = computed({
  get: () => props.open,
  set: (value: boolean) => emit('update:open', value),
});

const name = ref('');
const content = ref('');
const loading = ref(false);
const submitting = ref(false);
const errorMessage = ref('');
const isEdit = computed(() => props.project !== null);

async function initialize() {
  const project = props.project;
  loading.value = false;
  submitting.value = false;
  errorMessage.value = '';
  name.value = project?.name ?? '';
  content.value = '';
  if (!project) return;
  loading.value = true;
  try {
    const result = await api.readCompose(props.nodeId, project.name);
    if (props.open) content.value = result.content;
  } catch (error) {
    errorMessage.value = error instanceof Error ? error.message : 'Compose 文件读取失败';
  } finally {
    loading.value = false;
  }
}

watch(
  () => props.open,
  (open) => {
    if (open) void initialize();
  },
);

const nameValid = computed(() => /^[a-z0-9][a-z0-9_-]{0,62}$/.test(name.value.trim()));
const canSubmit = computed(
  () => !loading.value && !submitting.value && content.value.trim().length > 0 && (isEdit.value || nameValid.value),
);

async function submit() {
  if (!canSubmit.value) return;
  errorMessage.value = '';
  submitting.value = true;
  try {
    await api.deployCompose(props.nodeId, { name: name.value.trim(), content: content.value });
    emit('done');
    isOpen.value = false;
  } catch (error) {
    errorMessage.value = error instanceof Error ? error.message : 'Compose 部署失败';
  } finally {
    submitting.value = false;
  }
}
</script>

<template>
  <UModal
    v-model:open="isOpen"
    :ui="{
      content: 'flex max-h-[88vh] w-[94vw] max-w-[840px] flex-col overflow-hidden p-0',
      header: 'p-0',
      body: 'min-h-0 flex-1 overflow-y-auto p-0',
      footer: 'border-t border-[var(--app-line)] px-4 py-3',
    }"
  >
    <template #header="{ close }">
      <div class="flex w-full items-center justify-between border-b border-[var(--app-line)] py-3 pl-4 pr-2">
        <h2 class="text-[14px] font-semibold text-[var(--app-text)]">{{ isEdit ? '编辑 Compose' : '部署 Compose' }}</h2>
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
        <div class="flex flex-wrap items-end gap-3">
          <label class="block min-w-[220px] flex-1">
            <span class="field-label mb-1.5 block">项目名称（小写字母、数字、下划线、短横线）</span>
            <input
              v-model="name"
              class="field-input font-mono text-[12px]"
              maxlength="63"
              placeholder="my-app"
              :disabled="isEdit || submitting"
              :class="!name && !isEdit ? '' : !nameValid ? '!border-[var(--app-danger)]' : ''"
            />
          </label>
        </div>

        <div class="overflow-hidden rounded-[4px] border border-[var(--app-line)]">
          <div class="flex h-8 items-center justify-between border-b border-[var(--app-line)] bg-[var(--app-panel-2)] px-3">
            <span class="font-mono text-[10.5px] text-[var(--app-text-3)]">docker-compose.yml</span>
            <span class="font-mono text-[10px] text-[var(--app-text-3)]">{{ loading ? '加载中' : content.split('\n').length + ' 行' }}</span>
          </div>
          <textarea
            v-model="content"
            class="block h-[360px] w-full resize-y bg-[var(--app-bg)] px-3 py-2.5 font-mono text-[11.5px] leading-relaxed text-[var(--app-text)] outline-none placeholder:text-[var(--app-text-3)]"
            :spellcheck="false"
            :disabled="loading || submitting"
            placeholder="services:\n  app:\n    image: nginx:alpine\n    restart: unless-stopped\n    ports:\n      - &quot;8080:80&quot;"
          />
        </div>

        <p v-if="errorMessage" class="max-h-[140px] overflow-y-auto whitespace-pre-wrap break-words rounded-[4px] border border-[var(--app-line)] bg-[var(--app-danger-soft)] px-3 py-2 font-mono text-[11px] leading-relaxed text-[var(--app-danger)]">{{ errorMessage }}</p>
        <p v-if="submitting" class="text-[11.5px] text-[var(--app-text-3)]">正在执行 docker compose up -d，可能需要拉取镜像…</p>
      </div>
    </template>

    <template #footer>
      <div class="flex w-full items-center justify-end gap-2">
        <UButton color="neutral" variant="ghost" :disabled="submitting" @click="isOpen = false">取消</UButton>
        <UButton color="primary" icon="i-lucide-play" :loading="submitting" :disabled="!canSubmit" @click="submit">
          {{ isEdit ? '保存并启动' : '部署并启动' }}
        </UButton>
      </div>
    </template>
  </UModal>
</template>
