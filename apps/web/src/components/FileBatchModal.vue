<script setup lang="ts">
import type { FileArchiveFormat, FileEntry } from '@xekipanel/protocol';
import { computed, ref, watch } from 'vue';
import { api } from '@/api';
import type { FileBatchActionType } from '@/utils/file-actions';
import { basenameRemotePath, dirnameRemotePath, joinRemotePath } from '@/utils/remotePath';

const props = defineProps<{
  open: boolean;
  nodeId: string;
  currentPath: string;
  action: FileBatchActionType | null;
  entries: FileEntry[];
}>();
const emit = defineEmits<{ 'update:open': [value: boolean]; done: [] }>();

const isOpen = computed({
  get: () => props.open,
  set: (value: boolean) => emit('update:open', value),
});

const value = ref('');
const groupName = ref('');
const format = ref<FileArchiveFormat>('tar.gz');
const destination = ref('');
const recursive = ref(false);
const submitting = ref(false);
const errorMessage = ref('');

const title = computed(() => {
  switch (props.action) {
    case 'delete':
      return '批量移入回收站';
    case 'chmod':
      return '批量修改权限';
    case 'chown':
      return '批量修改所有者';
    case 'compress':
      return '批量压缩';
    default:
      return '';
  }
});

const submitLabel = computed(() => {
  switch (props.action) {
    case 'delete':
      return '移入回收站';
    case 'chmod':
    case 'chown':
      return '应用';
    case 'compress':
      return '压缩';
    default:
      return '确认';
  }
});

const hasDir = computed(() => props.entries.some((entry) => entry.type === 'dir'));

const canSubmit = computed(() => {
  if (!props.action || props.entries.length === 0) return false;
  if (props.action === 'chmod') return /^[0-7]{3,4}$/.test(value.value.trim());
  if (props.action === 'chown') return value.value.trim().length > 0 || groupName.value.trim().length > 0;
  if (props.action === 'compress') return destination.value.trim().length > 0;
  return true;
});

function defaultArchiveStem(): string {
  return props.entries.length === 1 ? (props.entries[0]?.name ?? 'archive') : 'archive';
}

function initialize() {
  if (!props.open || !props.action) return;
  errorMessage.value = '';
  submitting.value = false;
  recursive.value = false;
  value.value = '';
  groupName.value = '';
  const entries = props.entries;
  if (props.action === 'chmod') {
    const modes = new Set(entries.map((entry) => entry.mode));
    value.value = modes.size === 1 ? (entries[0]?.mode ?? '0644') : '0644';
  } else if (props.action === 'chown') {
    const owners = new Set(entries.map((entry) => entry.owner));
    const groups = new Set(entries.map((entry) => entry.group));
    value.value = owners.size === 1 ? (entries[0]?.owner ?? '') : '';
    groupName.value = groups.size === 1 ? (entries[0]?.group ?? '') : '';
  } else if (props.action === 'compress') {
    format.value = 'tar.gz';
    destination.value = joinRemotePath(props.currentPath, `${defaultArchiveStem()}.tar.gz`);
  }
}

watch(
  () => [props.open, props.action] as const,
  () => initialize(),
  { immediate: true },
);

function onFormatChange(next: FileArchiveFormat) {
  format.value = next;
  const suffix = next === 'zip' ? '.zip' : '.tar.gz';
  const previous = destination.value.trim() || joinRemotePath(props.currentPath, `${defaultArchiveStem()}.tar.gz`);
  const dir = dirnameRemotePath(previous);
  const base = basenameRemotePath(previous).replace(/(\.tar\.gz|\.zip)$/i, '') || defaultArchiveStem();
  destination.value = joinRemotePath(dir, `${base}${suffix}`);
}

function messageOf(error: unknown, fallback: string): string {
  return error instanceof Error ? error.message : fallback;
}

async function submit() {
  const action = props.action;
  if (!action || submitting.value || !canSubmit.value) return;
  errorMessage.value = '';
  submitting.value = true;
  try {
    const failures: string[] = [];
    if (action === 'delete') {
      for (const entry of props.entries) {
        try {
          await api.deleteFile(props.nodeId, entry.path);
        } catch (error) {
          failures.push(`${entry.name}: ${messageOf(error, '删除失败')}`);
        }
      }
      if (failures.length > 0) {
        emit('done');
        throw new Error(`${failures.length} 项失败：${failures.slice(0, 5).join('；')}${failures.length > 5 ? ' …' : ''}`);
      }
    } else if (action === 'chmod') {
      const mode = value.value.trim();
      if (!/^[0-7]{3,4}$/.test(mode)) throw new Error('权限应为 3–4 位八进制数字，例如 0644');
      for (const entry of props.entries) {
        try {
          await api.chmodFile(props.nodeId, {
            path: entry.path,
            mode,
            recursive: recursive.value && entry.type === 'dir',
          });
        } catch (error) {
          failures.push(`${entry.name}: ${messageOf(error, '修改权限失败')}`);
        }
      }
      if (failures.length > 0) {
        emit('done');
        throw new Error(`${failures.length} 项失败：${failures.slice(0, 5).join('；')}${failures.length > 5 ? ' …' : ''}`);
      }
    } else if (action === 'chown') {
      const owner = value.value.trim();
      const group = groupName.value.trim();
      if (!owner && !group) throw new Error('请填写所有者或所属组');
      for (const entry of props.entries) {
        try {
          await api.chownFile(props.nodeId, {
            path: entry.path,
            ...(owner ? { owner } : {}),
            ...(group ? { group } : {}),
            recursive: recursive.value && entry.type === 'dir',
          });
        } catch (error) {
          failures.push(`${entry.name}: ${messageOf(error, '修改所有者失败')}`);
        }
      }
      if (failures.length > 0) {
        emit('done');
        throw new Error(`${failures.length} 项失败：${failures.slice(0, 5).join('；')}${failures.length > 5 ? ' …' : ''}`);
      }
    } else if (action === 'compress') {
      await api.compressFiles(props.nodeId, {
        paths: props.entries.map((entry) => entry.path),
        format: format.value,
        destination: destination.value.trim(),
      });
    }
    emit('done');
    isOpen.value = false;
  } catch (error) {
    errorMessage.value = messageOf(error, '批量操作失败');
  } finally {
    submitting.value = false;
  }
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
        <div class="flex items-center gap-2">
          <h2 class="text-[14px] font-semibold text-[var(--app-text)]">{{ title }}</h2>
          <span class="font-mono text-[11px] text-[var(--app-text-3)]">{{ entries.length }} 项</span>
        </div>
        <UButton color="neutral" variant="ghost" square size="sm" icon="i-lucide-x" aria-label="关闭" :disabled="submitting" @click="close" />
      </div>
    </template>

    <template #body>
      <div v-if="action" class="space-y-3 px-4 py-4">
        <div class="max-h-[126px] overflow-y-auto rounded-[4px] border border-[var(--app-line)] bg-[var(--app-bg)]">
          <div
            v-for="entry in entries"
            :key="entry.path"
            class="flex items-center gap-2 border-b border-[var(--app-line)] px-2.5 py-1.5 last:border-b-0"
          >
            <UIcon
              :name="entry.type === 'dir' ? 'i-lucide-folder' : 'i-lucide-file'"
              class="size-3.5 shrink-0"
              :class="entry.type === 'dir' ? 'text-[var(--app-accent)]' : 'text-[var(--app-text-3)]'"
            />
            <span class="truncate font-mono text-[11.5px] text-[var(--app-text-2)]" :title="entry.path">{{ entry.name }}</span>
          </div>
        </div>

        <template v-if="action === 'delete'">
          <p class="text-[12.5px] leading-6 text-[var(--app-text)]">将选中的 {{ entries.length }} 项移入回收站？</p>
          <p class="truncate font-mono text-[10.5px] text-[var(--app-text-3)]">{{ currentPath }}</p>
        </template>

        <template v-else-if="action === 'chmod'">
          <label class="block">
            <span class="field-label mb-1.5 block">权限（八进制）</span>
            <input v-model="value" class="field-input font-mono" maxlength="4" placeholder="0644" :disabled="submitting" @keydown.enter.prevent="submit" />
          </label>
          <div class="flex flex-wrap gap-1.5">
            <button
              v-for="preset in ['0644', '0755', '0600', '0700', '0777']"
              :key="preset"
              type="button"
              class="chip transition-colors hover:border-[var(--app-line-strong)] hover:text-[var(--app-text)]"
              :disabled="submitting"
              @click="value = preset"
            >
              {{ preset }}
            </button>
          </div>
          <label v-if="hasDir" class="flex cursor-pointer items-center gap-2 text-[12px] text-[var(--app-text-2)]">
            <input v-model="recursive" type="checkbox" class="size-3.5 accent-[var(--app-accent)]" :disabled="submitting" />
            递归应用到选中目录的子项
          </label>
        </template>

        <template v-else-if="action === 'chown'">
          <div class="grid grid-cols-2 gap-3">
            <label class="block">
              <span class="field-label mb-1.5 block">所有者（用户）</span>
              <input v-model="value" class="field-input font-mono text-[12px]" maxlength="128" placeholder="root" :disabled="submitting" @keydown.enter.prevent="submit" />
            </label>
            <label class="block">
              <span class="field-label mb-1.5 block">所属组</span>
              <input v-model="groupName" class="field-input font-mono text-[12px]" maxlength="128" placeholder="root" :disabled="submitting" @keydown.enter.prevent="submit" />
            </label>
          </div>
          <label v-if="hasDir" class="flex cursor-pointer items-center gap-2 text-[12px] text-[var(--app-text-2)]">
            <input v-model="recursive" type="checkbox" class="size-3.5 accent-[var(--app-accent)]" :disabled="submitting" />
            递归应用到选中目录的子项
          </label>
        </template>

        <template v-else-if="action === 'compress'">
          <div class="grid grid-cols-[120px_1fr] gap-3">
            <label class="block">
              <span class="field-label mb-1.5 block">格式</span>
              <select
                :value="format"
                class="field-input"
                :disabled="submitting"
                @change="onFormatChange(($event.target as HTMLSelectElement).value as FileArchiveFormat)"
              >
                <option value="tar.gz">tar.gz</option>
                <option value="zip">zip</option>
              </select>
            </label>
            <label class="block">
              <span class="field-label mb-1.5 block">输出路径</span>
              <input v-model="destination" class="field-input font-mono text-[11.5px]" :disabled="submitting" @keydown.enter.prevent="submit" />
            </label>
          </div>
          <p class="font-mono text-[10.5px] text-[var(--app-text-3)]">位置：{{ currentPath }}</p>
        </template>

        <p v-if="errorMessage" class="break-words rounded-[4px] border border-[var(--app-line)] bg-[var(--app-danger-soft)] px-3 py-2 font-mono text-[11px] text-[var(--app-danger)]">{{ errorMessage }}</p>
      </div>
    </template>

    <template #footer>
      <div class="flex w-full items-center justify-end gap-2">
        <UButton color="neutral" variant="ghost" :disabled="submitting" @click="isOpen = false">取消</UButton>
        <UButton
          :color="action === 'delete' ? 'error' : 'primary'"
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
