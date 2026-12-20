<script setup lang="ts">
import type { BatchNodeResult } from '@xekipanel/protocol';
import { computed, reactive, ref } from 'vue';
import { useRouter } from 'vue-router';
import { api } from '@/api';
import ToggleSwitch from '@/components/ToggleSwitch.vue';
import { useAuthStore } from '@/stores/auth';
import { useNodesStore } from '@/stores/nodes';
import { formatBytes, formatDateTime } from '@/utils/format';

const MAX_DISTRIBUTE_BYTES = 5 * 1024 * 1024;

const router = useRouter();
const auth = useAuthStore();
const nodesStore = useNodesStore();
const canWrite = computed(() => auth.canWrite);

const tab = ref<'execute' | 'distribute'>('execute');
const selectedIds = ref<string[]>([]);
const running = ref(false);
const pageError = ref('');
const results = ref<BatchNodeResult[]>([]);
const resultsMeta = ref<{ mode: 'execute' | 'distribute'; at: number } | null>(null);

const executeForm = reactive({ script: '', timeoutSeconds: 60 });
const distributeForm = reactive({ targetDir: '', filename: '', overwrite: false });
const chosenFile = ref<File | null>(null);
const fileInput = ref<HTMLInputElement | null>(null);

const onlineNodes = computed(() => nodesStore.nodes.filter((node) => node.status === 'online'));
const selectedNodes = computed(() => nodesStore.nodes.filter((node) => selectedIds.value.includes(node.id)));
const successCount = computed(() => results.value.filter((item) => item.ok).length);
const failedCount = computed(() => results.value.length - successCount.value);
const canRunExecute = computed(
  () =>
    canWrite.value &&
    !running.value &&
    selectedNodes.value.length > 0 &&
    executeForm.script.trim().length > 0 &&
    Number.isInteger(Number(executeForm.timeoutSeconds)) &&
    Number(executeForm.timeoutSeconds) >= 1 &&
    Number(executeForm.timeoutSeconds) <= 1800,
);
const canRunDistribute = computed(
  () =>
    canWrite.value &&
    !running.value &&
    selectedNodes.value.length > 0 &&
    Boolean(chosenFile.value) &&
    (chosenFile.value?.size ?? 0) > 0 &&
    (chosenFile.value?.size ?? 0) <= MAX_DISTRIBUTE_BYTES &&
    distributeForm.targetDir.trim().startsWith('/') &&
    distributeForm.filename.trim().length > 0,
);

function errorText(error: unknown, fallback: string): string {
  return error instanceof Error ? error.message : fallback;
}

function toggleNode(id: string) {
  if (!canWrite.value) return;
  const index = selectedIds.value.indexOf(id);
  if (index >= 0) selectedIds.value.splice(index, 1);
  else selectedIds.value.push(id);
}

function selectAllOnline() {
  selectedIds.value = onlineNodes.value.map((node) => node.id);
}

function clearSelection() {
  selectedIds.value = [];
}

function switchTab(next: 'execute' | 'distribute') {
  if (tab.value === next) return;
  tab.value = next;
  pageError.value = '';
  results.value = [];
  resultsMeta.value = null;
}

function pickFile() {
  fileInput.value?.click();
}

function onFileChange(event: Event) {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0] ?? null;
  pageError.value = '';
  if (!file) return;
  if (file.size > MAX_DISTRIBUTE_BYTES) {
    pageError.value = '分发文件不能超过 5MB';
    chosenFile.value = null;
    input.value = '';
    return;
  }
  chosenFile.value = file;
  distributeForm.filename = file.name;
}

function fileToBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('读取文件失败'));
    reader.onload = () => {
      const result = String(reader.result ?? '');
      const comma = result.indexOf(',');
      if (comma < 0) reject(new Error('读取文件失败'));
      else resolve(result.slice(comma + 1));
    };
    reader.readAsDataURL(file);
  });
}

async function runExecute() {
  if (!canRunExecute.value) return;
  pageError.value = '';
  running.value = true;
  results.value = [];
  resultsMeta.value = null;
  try {
    const response = await api.batchExecute({
      nodeIds: selectedNodes.value.map((node) => node.id),
      script: executeForm.script,
      timeoutSeconds: Number(executeForm.timeoutSeconds),
    });
    results.value = response.results;
    resultsMeta.value = { mode: 'execute', at: Date.now() };
  } catch (error) {
    pageError.value = errorText(error, '批量执行失败');
  } finally {
    running.value = false;
  }
}

async function runDistribute() {
  if (!canRunDistribute.value) return;
  const file = chosenFile.value;
  if (!file) return;
  const filename = distributeForm.filename.trim();
  if (filename.includes('/') || filename.includes('\\')) {
    pageError.value = '文件名不能包含路径分隔符';
    return;
  }
  pageError.value = '';
  running.value = true;
  results.value = [];
  resultsMeta.value = null;
  try {
    const contentBase64 = await fileToBase64(file);
    const response = await api.batchDistribute({
      nodeIds: selectedNodes.value.map((node) => node.id),
      targetDir: distributeForm.targetDir.trim(),
      filename,
      contentBase64,
      overwrite: distributeForm.overwrite,
    });
    results.value = response.results;
    resultsMeta.value = { mode: 'distribute', at: Date.now() };
  } catch (error) {
    pageError.value = errorText(error, '文件分发失败');
  } finally {
    running.value = false;
  }
}

function formatDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return '--';
  if (ms < 1000) return `${Math.round(ms)}ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(ms < 10_000 ? 2 : 1)}s`;
  return `${Math.floor(ms / 60_000)}m ${Math.floor((ms % 60_000) / 1000)}s`;
}
</script>

<template>
  <div class="mx-auto max-w-[1680px] px-4 py-5 sm:px-6">
    <div class="mb-4 flex flex-wrap items-center gap-2">
      <h1 class="page-title">批量执行</h1>
      <span class="font-mono text-[11px] text-[var(--app-text-3)]">已选 {{ selectedNodes.length }} / {{ nodesStore.nodes.length }}</span>
    </div>

    <p v-if="pageError" class="mb-3 flex items-start justify-between gap-3 rounded-[4px] border border-[var(--app-line)] bg-[var(--app-panel)] px-3 py-2 text-[12px] text-[var(--app-danger)]">
      <span class="break-words">{{ pageError }}</span>
      <button type="button" class="shrink-0 text-[var(--app-text-3)] hover:text-[var(--app-text)]" @click="pageError = ''">关闭</button>
    </p>

    <section class="panel overflow-hidden">
      <div class="flex min-h-11 flex-wrap items-center gap-2 border-b border-[var(--app-line)] px-3.5 py-1.5">
        <h2 class="section-title">目标节点</h2>
        <span class="font-mono text-[10.5px] text-[var(--app-text-3)]">{{ selectedNodes.length }}</span>
        <div class="ml-auto flex items-center gap-1.5">
          <UButton color="neutral" variant="outline" size="xs" :disabled="onlineNodes.length === 0 || !canWrite" @click="selectAllOnline">全选在线</UButton>
          <UButton color="neutral" variant="ghost" size="xs" :disabled="selectedIds.length === 0" @click="clearSelection">清空</UButton>
        </div>
      </div>
      <div v-if="nodesStore.nodes.length === 0" class="flex flex-col items-center justify-center gap-3 py-14">
        <UIcon name="i-lucide-server" class="size-6 text-[var(--app-text-3)]" />
        <p class="text-[13px] text-[var(--app-text-2)]">暂无节点</p>
        <UButton color="primary" icon="i-lucide-arrow-left" @click="router.push({ name: 'dashboard' })">前往节点总览</UButton>
      </div>
      <div v-else class="flex flex-wrap gap-2 px-3.5 py-3">
        <label
          v-for="node in nodesStore.nodes"
          :key="node.id"
          class="flex items-center gap-2 rounded-[4px] border px-2.5 py-1.5 transition-colors duration-150"
          :class="[
            selectedIds.includes(node.id) ? 'border-[var(--app-accent)] bg-[var(--app-accent-soft)]' : 'border-[var(--app-line)]',
            node.status !== 'online' || !canWrite ? 'cursor-not-allowed opacity-55' : 'cursor-pointer hover:bg-[var(--app-panel-2)]',
          ]"
          :title="node.status !== 'online' ? '节点离线' : undefined"
        >
          <input
            type="checkbox"
            class="accent-[var(--app-accent)]"
            :checked="selectedIds.includes(node.id)"
            :disabled="node.status !== 'online' || !canWrite"
            @change="toggleNode(node.id)"
          />
          <span class="status-dot" :data-online="node.status === 'online'" />
          <span class="text-[12px] text-[var(--app-text)]">{{ node.name }}</span>
          <span class="max-w-[140px] truncate font-mono text-[10px] text-[var(--app-text-3)]">{{ node.hostname }}</span>
        </label>
      </div>
    </section>

    <div class="mb-3 mt-4 flex flex-wrap items-center gap-2">
      <div class="segmented">
        <button type="button" :data-active="tab === 'execute'" @click="switchTab('execute')">
          <UIcon name="i-lucide-square-terminal" class="size-3.5" />
          命令执行
        </button>
        <button type="button" :data-active="tab === 'distribute'" @click="switchTab('distribute')">
          <UIcon name="i-lucide-file-up" class="size-3.5" />
          文件分发
        </button>
      </div>
    </div>

    <!-- Execute -->
    <section v-if="tab === 'execute'" class="panel overflow-hidden">
      <div class="border-b border-[var(--app-line)] px-3.5 py-3">
        <label class="block">
          <span class="field-label mb-1.5 block">命令脚本</span>
          <textarea
            v-model="executeForm.script"
            class="field-input h-auto resize-y py-2 font-mono text-[12px] leading-[1.6]"
            rows="8"
            spellcheck="false"
            placeholder="#!/usr/bin/env bash"
            :disabled="running"
          />
        </label>
      </div>
      <div class="flex flex-wrap items-center gap-2 px-3.5 py-3">
        <label class="flex items-center gap-2 text-[12px] text-[var(--app-text-2)]">
          超时 (秒)
          <input
            v-model.number="executeForm.timeoutSeconds"
            class="field-input h-8 w-[96px] font-mono text-[12px]"
            type="number"
            min="1"
            max="1800"
            step="1"
            :disabled="running"
          />
        </label>
        <UButton
          class="ml-auto"
          color="primary"
          icon="i-lucide-play"
          :loading="running && resultsMeta === null"
          :disabled="!canRunExecute"
          @click="runExecute"
        >
          执行
        </UButton>
      </div>
    </section>

    <!-- Distribute -->
    <section v-else class="panel overflow-hidden">
      <div class="space-y-3.5 border-b border-[var(--app-line)] px-3.5 py-3.5">
        <div>
          <span class="field-label mb-1.5 block">文件</span>
          <div class="flex flex-wrap items-center gap-2">
            <input ref="fileInput" type="file" class="hidden" :disabled="running" @change="onFileChange" />
            <UButton color="neutral" variant="outline" icon="i-lucide-paperclip" :disabled="running" @click="pickFile">选择文件</UButton>
            <span v-if="chosenFile" class="truncate font-mono text-[11.5px] text-[var(--app-text-2)]">
              {{ chosenFile.name }} · {{ formatBytes(chosenFile.size) }}
            </span>
            <span v-else class="text-[12px] text-[var(--app-text-3)]">未选择文件</span>
          </div>
        </div>
        <div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <label class="block">
            <span class="field-label mb-1.5 block">目标目录</span>
            <input
              v-model="distributeForm.targetDir"
              class="field-input font-mono text-[12px]"
              type="text"
              placeholder="/tmp"
              :disabled="running"
            />
          </label>
          <label class="block">
            <span class="field-label mb-1.5 block">文件名</span>
            <input
              v-model="distributeForm.filename"
              class="field-input font-mono text-[12px]"
              type="text"
              maxlength="255"
              :disabled="running"
            />
          </label>
        </div>
        <div class="flex items-center justify-between gap-2">
          <span class="text-[12px] text-[var(--app-text-2)]">覆盖已存在的文件</span>
          <ToggleSwitch v-model="distributeForm.overwrite" :disabled="running" label="覆盖已存在的文件" />
        </div>
      </div>
      <div class="flex items-center gap-2 px-3.5 py-3">
        <span class="text-[11.5px] text-[var(--app-text-3)]">单个文件上限 {{ formatBytes(MAX_DISTRIBUTE_BYTES) }}</span>
        <UButton
          class="ml-auto"
          color="primary"
          icon="i-lucide-file-up"
          :loading="running && resultsMeta === null"
          :disabled="!canRunDistribute"
          @click="runDistribute"
        >
          分发
        </UButton>
      </div>
    </section>

    <!-- Results -->
    <section v-if="running || resultsMeta" class="panel mt-4 overflow-hidden">
      <div class="flex min-h-11 flex-wrap items-center gap-2 border-b border-[var(--app-line)] px-3.5 py-1.5">
        <h2 class="section-title">{{ resultsMeta?.mode === 'distribute' ? '分发结果' : '执行结果' }}</h2>
        <template v-if="resultsMeta">
          <span class="inline-flex items-center gap-1.5 text-[11.5px] text-[var(--app-accent)]">
            <span class="size-1.5 rounded-full bg-[var(--app-accent)]" />
            成功 {{ successCount }}
          </span>
          <span v-if="failedCount > 0" class="inline-flex items-center gap-1.5 text-[11.5px] text-[var(--app-danger)]">
            <span class="size-1.5 rounded-full bg-[var(--app-danger)]" />
            失败 {{ failedCount }}
          </span>
          <span class="ml-auto font-mono text-[10.5px] text-[var(--app-text-3)]">{{ formatDateTime(resultsMeta.at) }}</span>
        </template>
        <span v-else class="font-mono text-[10.5px] text-[var(--app-text-3)]">执行中</span>
      </div>
      <div v-if="running && results.length === 0" class="flex items-center justify-center py-12 text-[12px] text-[var(--app-text-3)]">加载中</div>
      <div v-else>
        <div v-for="result in results" :key="result.nodeId" class="border-b border-[var(--app-line)] last:border-b-0">
          <div class="flex flex-wrap items-center gap-x-3 gap-y-1 px-3.5 py-2.5">
            <span class="size-1.5 shrink-0 rounded-full" :style="{ backgroundColor: result.ok ? 'var(--app-accent)' : 'var(--app-danger)' }" />
            <span class="text-[12.5px] font-medium text-[var(--app-text)]">{{ result.nodeName }}</span>
            <span v-if="resultsMeta?.mode === 'execute'" class="mono-value text-[10.5px] text-[var(--app-text-3)]">exit {{ result.exitCode ?? '--' }}</span>
            <span class="mono-value text-[10.5px] text-[var(--app-text-3)]">{{ formatDuration(result.durationMs) }}</span>
            <span v-if="result.error" class="min-w-0 flex-1 truncate text-[11.5px] text-[var(--app-danger)]" :title="result.error">{{ result.error }}</span>
            <span v-else-if="resultsMeta?.mode === 'distribute'" class="min-w-0 flex-1 truncate font-mono text-[11px] text-[var(--app-text-2)]" :title="result.output">{{ result.output }}</span>
          </div>
          <div v-if="resultsMeta?.mode === 'execute'" class="px-3.5 pb-3">
            <pre v-if="result.output" class="max-h-[220px] overflow-auto whitespace-pre-wrap break-words rounded-[4px] border border-[var(--app-line)] bg-[#0f1211] p-3 font-mono text-[11px] leading-[1.6] text-[#c8d0ca]">{{ result.output }}</pre>
            <p v-else class="font-mono text-[11px] text-[var(--app-text-3)]">（无输出）</p>
          </div>
        </div>
      </div>
    </section>
  </div>
</template>
