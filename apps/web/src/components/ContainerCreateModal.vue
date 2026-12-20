<script setup lang="ts">
import type { DockerContainerCreateRequest } from '@xekipanel/protocol';
import { computed, reactive, ref, watch } from 'vue';
import { api } from '@/api';

const props = defineProps<{ open: boolean; nodeId: string; networks: string[] }>();
const emit = defineEmits<{ 'update:open': [value: boolean]; created: [id: string] }>();

const isOpen = computed({
  get: () => props.open,
  set: (value: boolean) => emit('update:open', value),
});

const form = reactive({
  name: '',
  image: '',
  command: '',
  restartPolicy: 'unless-stopped' as DockerContainerCreateRequest['restartPolicy'],
  network: '',
  envText: '',
  portsText: '',
  bindsText: '',
});
const submitting = ref(false);
const errorMessage = ref('');

const restartOptions = [
  { value: 'unless-stopped', label: 'unless-stopped' },
  { value: 'always', label: 'always' },
  { value: 'on-failure', label: 'on-failure' },
  { value: 'no', label: 'no' },
];

function reset() {
  form.name = '';
  form.image = '';
  form.command = '';
  form.restartPolicy = 'unless-stopped';
  form.network = '';
  form.envText = '';
  form.portsText = '';
  form.bindsText = '';
  submitting.value = false;
  errorMessage.value = '';
}

watch(
  () => props.open,
  (open) => {
    if (open) reset();
  },
);

function lines(value: string): string[] {
  return value
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);
}

async function submit() {
  if (submitting.value) return;
  errorMessage.value = '';
  const image = form.image.trim();
  if (!image) {
    errorMessage.value = '请填写镜像名称';
    return;
  }
  const env = lines(form.envText);
  if (env.some((item) => !item.includes('='))) {
    errorMessage.value = '环境变量格式应为 KEY=VALUE，每行一条';
    return;
  }
  submitting.value = true;
  try {
    const result = await api.createDockerContainer(props.nodeId, {
      name: form.name.trim(),
      image,
      command: form.command.trim(),
      env,
      ports: lines(form.portsText),
      binds: lines(form.bindsText),
      restartPolicy: form.restartPolicy,
      network: form.network.trim(),
      labels: {},
    });
    emit('created', result.id);
    isOpen.value = false;
  } catch (error) {
    errorMessage.value = error instanceof Error ? error.message : '创建容器失败';
  } finally {
    submitting.value = false;
  }
}
</script>

<template>
  <UModal
    :open="isOpen"
    :ui="{
      content: 'max-w-[660px] overflow-hidden p-0',
      header: 'p-0',
      body: 'p-0',
      footer: 'border-t border-[var(--app-line)] px-4 py-3',
    }"
    @update:open="(value: boolean) => { if (!submitting) isOpen = value; }"
  >
    <template #header="{ close }">
      <div class="flex w-full items-center justify-between border-b border-[var(--app-line)] py-3 pl-4 pr-2">
        <h2 class="text-[14px] font-semibold text-[var(--app-text)]">创建容器</h2>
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
            <span class="field-label mb-1.5 block">容器名称</span>
            <input v-model="form.name" class="field-input font-mono text-[12px]" maxlength="128" placeholder="my-app" />
          </label>
          <label class="block">
            <span class="field-label mb-1.5 block">镜像</span>
            <input v-model="form.image" class="field-input font-mono text-[12px]" maxlength="512" placeholder="nginx:alpine" />
          </label>
          <label class="block sm:col-span-2">
            <span class="field-label mb-1.5 block">启动命令（可选，空格分隔参数）</span>
            <input v-model="form.command" class="field-input font-mono text-[12px]" maxlength="4096" placeholder="nginx -g daemon off;" />
          </label>
          <label class="block">
            <span class="field-label mb-1.5 block">重启策略</span>
            <select v-model="form.restartPolicy" class="field-input">
              <option v-for="option in restartOptions" :key="option.value" :value="option.value">{{ option.label }}</option>
            </select>
          </label>
          <label class="block">
            <span class="field-label mb-1.5 block">网络（可选）</span>
            <input v-model="form.network" class="field-input font-mono text-[12px]" list="docker-network-options" maxlength="128" placeholder="bridge" />
            <datalist id="docker-network-options">
              <option v-for="network in networks" :key="network" :value="network" />
            </datalist>
          </label>
          <label class="block sm:col-span-2">
            <span class="field-label mb-1.5 block">环境变量（每行 KEY=VALUE）</span>
            <textarea v-model="form.envText" class="field-input h-[72px] resize-y py-2 font-mono text-[11.5px] leading-5" placeholder="TZ=Asia/Shanghai" spellcheck="false" />
          </label>
          <label class="block sm:col-span-2">
            <span class="field-label mb-1.5 block">端口映射（每行 host:container[/tcp]）</span>
            <textarea v-model="form.portsText" class="field-input h-[68px] resize-y py-2 font-mono text-[11.5px] leading-5" placeholder="8080:80&#10;127.0.0.1:8443:443/tcp" spellcheck="false" />
          </label>
          <label class="block sm:col-span-2">
            <span class="field-label mb-1.5 block">数据卷（每行 host:container[:ro]）</span>
            <textarea v-model="form.bindsText" class="field-input h-[68px] resize-y py-2 font-mono text-[11.5px] leading-5" placeholder="/opt/app/data:/data&#10;/etc/localtime:/etc/localtime:ro" spellcheck="false" />
          </label>
        </div>
        <p v-if="errorMessage" class="break-words text-[12px] text-[var(--app-danger)]">{{ errorMessage }}</p>
      </div>
    </template>

    <template #footer>
      <div class="flex w-full items-center justify-end gap-2">
        <UButton color="neutral" variant="ghost" :disabled="submitting" @click="isOpen = false">取消</UButton>
        <UButton color="primary" icon="i-lucide-play" :loading="submitting" @click="submit">创建并启动</UButton>
      </div>
    </template>
  </UModal>
</template>
