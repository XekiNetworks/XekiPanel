<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { api } from '@/api';

const props = defineProps<{
  open: boolean;
  nodeId: string;
  mode: 'create' | 'edit';
  projectName?: string;
  initialContent?: string;
}>();
const emit = defineEmits<{ 'update:open': [value: boolean]; done: [] }>();

const isOpen = computed({
  get: () => props.open,
  set: (value: boolean) => emit('update:open', value),
});

const DEFAULT_COMPOSE = `services:
  app:
    image: nginx:alpine
    container_name: my-app
    restart: unless-stopped
    ports:
      - "8080:80"
    volumes:
      - ./html:/usr/share/nginx/html:ro
`;

const name = ref('');
const content = ref('');
const submitting = ref(false);
const errorMessage = ref('');

watch(
  () => props.open,
  (open) => {
    if (!open) return;
    name.value = props.projectName ?? '';
    content.value = props.initialContent ?? (props.mode === 'create' ? DEFAULT_COMPOSE : '');
    submitting.value = false;
    errorMessage.value = '';
  },
);

async function submit() {
  if (submitting.value) return;
  errorMessage.value = '';
  const projectName = name.value.trim();
  if (!projectName) {
    errorMessage.value = '请填写项目名称';
    return;
  }
  if (!/^[a-z0-9][a-z0-9_-]{0,62}$/.test(projectName)) {
    errorMessage.value = '项目名称仅允许小写字母、数字、下划线和短横线';
    return;
  }
  if (!content.value.trim()) {
    errorMessage.value = 'Compose 内容不能为空';
    return;
  }
  submitting.value = true;
  try {
    await api.deployCompose(props.nodeId, { name: projectName, content: content.value });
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
    :open="isOpen"
    :ui="{
      content: 'max-w-[760px] overflow-hidden p-0',
      header: 'p-0',
      body: 'p-0',
      footer: 'border-t border-[var(--app-line)] px-4 py-3',
    }"
    @update:open="(value: boolean) => { if (!submitting) isOpen = value; }"
  >
    <template #header="{ close }">
      <div class="flex w-full items-center justify-between border-b border-[var(--app-line)] py-3 pl-4 pr-2">
        <h2 class="text-[14px] font-semibold text-[var(--app-text)]">{{ mode === 'create' ? '部署 Compose' : '编辑 Compose' }}</h2>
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
          <span class="field-label mb-1.5 block">项目名称</span>
          <input
            v-model="name"
            class="field-input font-mono text-[12px]"
            maxlength="63"
            placeholder="my-project"
            :disabled="mode === 'edit' || submitting"
          />
        </label>
        <label class="block">
          <span class="field-label mb-1.5 block">docker-compose.yml</span>
          <textarea
            v-model="content"
            class="field-input h-[340px] resize-y py-2.5 font-mono text-[11.5px] leading-[1.6]"
            spellcheck="false"
            :disabled="submitting"
          />
        </label>
        <p class="text-[11px] text-[var(--app-text-3)]">
          保存后执行 <span class="font-mono">docker compose -p {{ name || '<project>' }} up -d --remove-orphans</span>
        </p>
        <p v-if="errorMessage" class="max-h-[120px] overflow-y-auto whitespace-pre-wrap break-words text-[12px] text-[var(--app-danger)]">{{ errorMessage }}</p>
      </div>
    </template>

    <template #footer>
      <div class="flex w-full items-center justify-end gap-2">
        <UButton color="neutral" variant="ghost" :disabled="submitting" @click="isOpen = false">取消</UButton>
        <UButton color="primary" icon="i-lucide-play" :loading="submitting" @click="submit">
          {{ mode === 'create' ? '部署' : '保存并更新' }}
        </UButton>
      </div>
    </template>
  </UModal>
</template>
