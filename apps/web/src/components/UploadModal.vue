<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue';
import { uploadFile } from '@/api/upload';
import { formatBytes } from '@/utils/format';
import { joinRemotePath } from '@/utils/remotePath';

const props = defineProps<{ open: boolean; nodeId: string; currentPath: string }>();
const emit = defineEmits<{ 'update:open': [value: boolean]; done: [] }>();

const isOpen = computed({
  get: () => props.open,
  set: (value: boolean) => emit('update:open', value),
});

const files = ref<File[]>([]);
const overwrite = ref(true);
const uploading = ref(false);
const errorMessage = ref('');
const progressLoaded = ref(0);
const progressTotal = ref(0);
const activeName = ref('');
const fileInput = ref<HTMLInputElement | null>(null);
let controller: AbortController | null = null;
let completedBytes = 0;

const percent = computed(() => {
  if (progressTotal.value <= 0) return uploading.value ? 0 : 100;
  return Math.min(100, Math.round((progressLoaded.value / progressTotal.value) * 100));
});

watch(
  () => props.open,
  (open) => {
    if (!open) return;
    files.value = [];
    overwrite.value = true;
    uploading.value = false;
    errorMessage.value = '';
    progressLoaded.value = 0;
    progressTotal.value = 0;
    activeName.value = '';
    completedBytes = 0;
    void nextTick(() => {
      if (fileInput.value) fileInput.value.value = '';
    });
  },
);

function onFilesChange(event: Event) {
  const input = event.target as HTMLInputElement;
  files.value = input.files ? Array.from(input.files) : [];
  progressLoaded.value = 0;
  progressTotal.value = files.value.reduce((sum, file) => sum + file.size, 0);
  errorMessage.value = '';
}

function requestClose() {
  if (uploading.value) return;
  isOpen.value = false;
}

function handleOpenUpdate(value: boolean) {
  if (!value && uploading.value) return;
  isOpen.value = value;
}

async function startUpload() {
  if (uploading.value || files.value.length === 0) return;
  uploading.value = true;
  errorMessage.value = '';
  controller = new AbortController();
  completedBytes = 0;
  progressLoaded.value = 0;
  progressTotal.value = files.value.reduce((sum, file) => sum + file.size, 0);
  try {
    for (const file of files.value) {
      activeName.value = file.name;
      await uploadFile({
        nodeId: props.nodeId,
        file,
        path: joinRemotePath(props.currentPath, file.name),
        overwrite: overwrite.value,
        signal: controller.signal,
        onProgress: (loaded) => {
          progressLoaded.value = Math.min(progressTotal.value, completedBytes + loaded);
        },
      });
      completedBytes += file.size;
      progressLoaded.value = Math.min(progressTotal.value, completedBytes);
    }
    emit('done');
    isOpen.value = false;
  } catch (error) {
    errorMessage.value = error instanceof Error ? error.message : '上传失败';
  } finally {
    uploading.value = false;
    controller = null;
    activeName.value = '';
  }
}

function cancelUpload() {
  controller?.abort();
}
</script>

<template>
  <UModal
    :open="isOpen"
    :ui="{
      content: 'max-w-[560px] overflow-hidden p-0',
      header: 'p-0',
      body: 'p-0',
      footer: 'border-t border-[var(--app-line)] px-4 py-3',
    }"
    @update:open="handleOpenUpdate"
  >
    <template #header="{ close }">
      <div class="flex w-full items-center justify-between border-b border-[var(--app-line)] py-3 pl-4 pr-2">
        <h2 class="text-[14px] font-semibold text-[var(--app-text)]">上传文件</h2>
        <UButton color="neutral" variant="ghost" square size="sm" icon="i-lucide-x" aria-label="关闭" :disabled="uploading" @click="close" />
      </div>
    </template>

    <template #body>
      <div
        v-motion
        :initial="{ opacity: 0, y: 4 }"
        :enter="{ opacity: 1, y: 0, transition: { duration: 180, ease: 'easeOut' } }"
        class="space-y-3.5 px-4 py-4"
      >
        <p class="truncate font-mono text-[10.5px] text-[var(--app-text-3)]">目标目录：{{ currentPath }}</p>

        <label class="block">
          <span class="field-label mb-1.5 block">选择文件（可多选）</span>
          <input
            ref="fileInput"
            type="file"
            multiple
            class="block w-full cursor-pointer text-[12px] text-[var(--app-text-2)] file:mr-3 file:cursor-pointer file:rounded-[4px] file:border file:border-[var(--app-line)] file:bg-[var(--app-panel-2)] file:px-2.5 file:py-1.5 file:text-[12px] file:text-[var(--app-text)] hover:file:border-[var(--app-line-strong)]"
            :disabled="uploading"
            @change="onFilesChange"
          />
        </label>

        <div v-if="files.length > 0" class="max-h-[150px] overflow-y-auto rounded-[4px] border border-[var(--app-line)]">
          <div v-for="file in files" :key="`${file.name}-${file.size}-${file.lastModified}`" class="flex items-center justify-between gap-3 border-b border-[var(--app-line)] px-2.5 py-1.5 text-[11.5px] last:border-b-0">
            <span class="truncate text-[var(--app-text-2)]">{{ file.name }}</span>
            <span class="mono-value shrink-0 text-[10.5px] text-[var(--app-text-3)]">{{ formatBytes(file.size) }}</span>
          </div>
        </div>

        <label class="flex cursor-pointer items-center gap-2 text-[12px] text-[var(--app-text-2)]">
          <input v-model="overwrite" type="checkbox" class="size-3.5 accent-[var(--app-accent)]" :disabled="uploading" />
          覆盖同名文件
        </label>

        <div v-if="uploading || progressLoaded > 0" class="space-y-1.5">
          <div class="flex items-center justify-between text-[11px] text-[var(--app-text-3)]">
            <span class="truncate">{{ uploading ? `正在上传 ${activeName}` : '上传完成' }}</span>
            <span class="mono-value shrink-0">{{ formatBytes(progressLoaded) }} / {{ formatBytes(progressTotal) }} · {{ percent }}%</span>
          </div>
          <div class="h-[3px] overflow-hidden rounded-[2px] bg-[var(--app-panel-3)]">
            <div class="h-full rounded-[2px] bg-[var(--app-accent)] transition-[width] duration-150 ease-out" :style="{ width: `${percent}%` }" />
          </div>
        </div>

        <p v-if="errorMessage" class="break-words text-[12px] text-[var(--app-danger)]">{{ errorMessage }}</p>
      </div>
    </template>

    <template #footer>
      <div class="flex w-full items-center justify-end gap-2">
        <template v-if="uploading">
          <UButton color="neutral" variant="outline" @click="cancelUpload">取消上传</UButton>
        </template>
        <template v-else>
          <UButton color="neutral" variant="ghost" @click="requestClose">取消</UButton>
          <UButton color="primary" icon="i-lucide-upload" :disabled="files.length === 0" @click="startUpload">
            {{ errorMessage ? '重试上传' : '开始上传' }}
          </UButton>
        </template>
      </div>
    </template>
  </UModal>
</template>
