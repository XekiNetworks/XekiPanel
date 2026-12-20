<script setup lang="ts">
import type { FileArchiveFormat } from '@xekipanel/protocol';
import { computed, ref, watch } from 'vue';
import { api } from '@/api';
import { actionDefaults, type FileActionState } from '@/utils/file-actions';
import { dirnameRemotePath, joinRemotePath } from '@/utils/remotePath';

const props = defineProps<{
  open: boolean;
  nodeId: string;
  currentPath: string;
  action: FileActionState | null;
}>();
const emit = defineEmits<{ 'update:open': [value: boolean]; done: [] }>();

const isOpen = computed({
  get: () => props.open,
  set: (value: boolean) => emit('update:open', value),
});

const title = computed(() => (props.action ? actionDefaults(props.action, props.currentPath).title : ''));
const value = ref('');
const destination = ref('');
const format = ref<FileArchiveFormat>('tar.gz');
const group = ref('');
const recursive = ref(false);
const submitting = ref(false);
const errorMessage = ref('');

function initialize() {
  if (!props.open || !props.action) return;
  const defaults = actionDefaults(props.action, props.currentPath);
  value.value = defaults.value;
  destination.value = defaults.destination ?? '';
  format.value = props.action.format ?? 'tar.gz';
  group.value = props.action.type === 'chown' ? (defaults.destination ?? '') : '';
  recursive.value = false;
  submitting.value = false;
  errorMessage.value = '';
}

watch(
  () => [props.open, props.action] as const,
  () => initialize(),
  { immediate: true },
);

function onFormatChange(next: FileArchiveFormat) {
  format.value = next;
  const entry = props.action?.entry;
  if (!entry) return;
  const suffix = next === 'zip' ? '.zip' : '.tar.gz';
  destination.value = joinRemotePath(dirnameRemotePath(entry.path), `${entry.name}${suffix}`);
}

const submitLabel = computed(() => {
  switch (props.action?.type) {
    case 'mkdir':
      return '创建';
    case 'newfile':
      return '创建';
    case 'rename':
      return '重命名';
    case 'chmod':
    case 'chown':
      return '应用';
    case 'compress':
      return '压缩';
    case 'extract':
      return '解压';
    case 'delete':
      return '移入回收站';
    default:
      return '确认';
  }
});

const canSubmit = computed(() => {
  const type = props.action?.type;
  if (!type) return false;
  if (type === 'mkdir' || type === 'newfile' || type === 'rename') return value.value.trim().length > 0;
  if (type === 'chmod') return /^[0-7]{3,4}$/.test(value.value.trim());
  if (type === 'chown') return value.value.trim().length > 0 || group.value.trim().length > 0;
  if (type === 'compress' || type === 'extract') return destination.value.trim().length > 0;
  return true;
});

function validateName(name: string): string | null {
  if (!name || name === '.' || name === '..' || name.includes('/') || name.includes('\\')) return '名称不能包含斜杠或为空';
  if (name.length > 255) return '名称过长';
  return null;
}

async function submit() {
  const action = props.action;
  if (!action || submitting.value || !canSubmit.value) return;
  errorMessage.value = '';
  submitting.value = true;
  try {
    switch (action.type) {
      case 'mkdir':
      case 'newfile': {
        const name = value.value.trim();
        const invalid = validateName(name);
        if (invalid) throw new Error(invalid);
        const target = joinRemotePath(props.currentPath, name);
        if (action.type === 'mkdir') await api.mkdir(props.nodeId, target);
        else await api.createFile(props.nodeId, target);
        break;
      }
      case 'rename': {
        const entry = action.entry;
        if (!entry) throw new Error('缺少目标文件');
        const name = value.value.trim();
        const invalid = validateName(name);
        if (invalid) throw new Error(invalid);
        await api.renameFile(props.nodeId, {
          from: entry.path,
          to: joinRemotePath(dirnameRemotePath(entry.path), name),
        });
        break;
      }
      case 'chmod': {
        const entry = action.entry;
        if (!entry) throw new Error('缺少目标文件');
        if (!/^[0-7]{3,4}$/.test(value.value.trim())) throw new Error('权限应为 3–4 位八进制数字，例如 0644');
        await api.chmodFile(props.nodeId, { path: entry.path, mode: value.value.trim(), recursive: recursive.value });
        break;
      }
      case 'chown': {
        const entry = action.entry;
        if (!entry) throw new Error('缺少目标文件');
        const owner = value.value.trim();
        const groupName = group.value.trim();
        if (!owner && !groupName) throw new Error('请填写所有者或所属组');
        await api.chownFile(props.nodeId, {
          path: entry.path,
          ...(owner ? { owner } : {}),
          ...(groupName ? { group: groupName } : {}),
          recursive: recursive.value,
        });
        break;
      }
      case 'compress': {
        const entry = action.entry;
        if (!entry) throw new Error('缺少目标文件');
        await api.compressFile(props.nodeId, entry.path, format.value, destination.value.trim());
        break;
      }
      case 'extract': {
        const entry = action.entry;
        if (!entry) throw new Error('缺少压缩包');
        await api.extractFile(props.nodeId, { path: entry.path, destination: destination.value.trim() });
        break;
      }
      case 'delete': {
        const entry = action.entry;
        if (!entry) throw new Error('缺少目标文件');
        await api.deleteFile(props.nodeId, entry.path);
        break;
      }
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
      content: 'max-w-[520px] overflow-hidden p-0',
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
        v-if="action"
        v-motion
        :initial="{ opacity: 0, y: 4 }"
        :enter="{ opacity: 1, y: 0, transition: { duration: 180, ease: 'easeOut' } }"
        class="space-y-3 px-4 py-4"
      >
        <template v-if="action.type === 'mkdir' || action.type === 'newfile'">
          <label class="block">
            <span class="field-label mb-1.5 block">名称</span>
            <input v-model="value" class="field-input" maxlength="255" :placeholder="action.type === 'mkdir' ? '文件夹名称' : '文件名，如 app.conf'" @keydown.enter.prevent="submit" />
          </label>
          <p class="truncate font-mono text-[10.5px] text-[var(--app-text-3)]">位置：{{ currentPath }}</p>
        </template>

        <template v-else-if="action.type === 'rename'">
          <p class="truncate font-mono text-[10.5px] text-[var(--app-text-3)]">原名称：{{ action.entry?.name }}</p>
          <label class="block">
            <span class="field-label mb-1.5 block">新名称</span>
            <input v-model="value" class="field-input" maxlength="255" @keydown.enter.prevent="submit" />
          </label>
        </template>

        <template v-else-if="action.type === 'chmod'">
          <p class="truncate text-[12.5px] text-[var(--app-text)]">{{ action.entry?.name }}</p>
          <label class="block">
            <span class="field-label mb-1.5 block">权限（八进制）</span>
            <input v-model="value" class="field-input font-mono" maxlength="4" placeholder="0644" @keydown.enter.prevent="submit" />
          </label>
          <div class="flex flex-wrap gap-1.5">
            <button v-for="preset in ['0644', '0755', '0600', '0700', '0777']" :key="preset" type="button" class="chip transition-colors hover:border-[var(--app-line-strong)] hover:text-[var(--app-text)]" @click="value = preset">{{ preset }}</button>
          </div>
          <label v-if="action.entry?.type === 'dir'" class="flex cursor-pointer items-center gap-2 text-[12px] text-[var(--app-text-2)]">
            <input v-model="recursive" type="checkbox" class="size-3.5 accent-[var(--app-accent)]" />
            递归应用到子目录和文件
          </label>
        </template>

        <template v-else-if="action.type === 'chown'">
          <p class="truncate text-[12.5px] text-[var(--app-text)]">{{ action.entry?.name }}</p>
          <div class="grid grid-cols-2 gap-3">
            <label class="block">
              <span class="field-label mb-1.5 block">所有者（用户）</span>
              <input v-model="value" class="field-input font-mono text-[12px]" maxlength="128" placeholder="root" @keydown.enter.prevent="submit" />
            </label>
            <label class="block">
              <span class="field-label mb-1.5 block">所属组</span>
              <input v-model="group" class="field-input font-mono text-[12px]" maxlength="128" placeholder="root" @keydown.enter.prevent="submit" />
            </label>
          </div>
          <label v-if="action.entry?.type === 'dir'" class="flex cursor-pointer items-center gap-2 text-[12px] text-[var(--app-text-2)]">
            <input v-model="recursive" type="checkbox" class="size-3.5 accent-[var(--app-accent)]" />
            递归应用到子目录和文件
          </label>
        </template>

        <template v-else-if="action.type === 'compress'">
          <p class="truncate text-[12.5px] text-[var(--app-text)]">{{ action.entry?.name }}</p>
          <div class="grid grid-cols-[120px_1fr] gap-3">
            <label class="block">
              <span class="field-label mb-1.5 block">格式</span>
              <select :value="format" class="field-input" @change="onFormatChange(($event.target as HTMLSelectElement).value as FileArchiveFormat)">
                <option value="tar.gz">tar.gz</option>
                <option value="zip">zip</option>
              </select>
            </label>
            <label class="block">
              <span class="field-label mb-1.5 block">输出路径</span>
              <input v-model="destination" class="field-input font-mono text-[11.5px]" @keydown.enter.prevent="submit" />
            </label>
          </div>
        </template>

        <template v-else-if="action.type === 'extract'">
          <p class="truncate text-[12.5px] text-[var(--app-text)]">{{ action.entry?.name }}</p>
          <label class="block">
            <span class="field-label mb-1.5 block">解压到（目录需不存在）</span>
            <input v-model="destination" class="field-input font-mono text-[11.5px]" @keydown.enter.prevent="submit" />
          </label>
        </template>

        <template v-else-if="action.type === 'delete'">
          <p class="text-[12.5px] leading-6 text-[var(--app-text)]">
            将「{{ action.entry?.name }}」移入回收站？
          </p>
          <p class="truncate font-mono text-[10.5px] text-[var(--app-text-3)]">{{ action.entry?.path }}</p>
        </template>

        <p v-if="errorMessage" class="break-words text-[12px] text-[var(--app-danger)]">{{ errorMessage }}</p>
      </div>
    </template>

    <template #footer>
      <div class="flex w-full items-center justify-end gap-2">
        <UButton color="neutral" variant="ghost" :disabled="submitting" @click="isOpen = false">取消</UButton>
        <UButton
          :color="action?.type === 'delete' ? 'error' : 'primary'"
          :loading="submitting"
          :disabled="!canSubmit"
          @click="submit"
        >
          {{ submitLabel }}
        </UButton>
      </div>
    </template>
  </UModal>
</template>
