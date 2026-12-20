<script setup lang="ts">
import type { AuditLog } from '@xekipanel/protocol';
import { computed, onMounted, reactive, ref } from 'vue';
import { api } from '@/api';
import { formatDateTime } from '@/utils/format';

const PAGE_SIZE = 50;
const METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'];

const logs = ref<AuditLog[]>([]);
const total = ref(0);
const offset = ref(0);
const loading = ref(false);
const pageError = ref('');
const filters = reactive({ username: '', method: '', nodeId: '' });
const applied = reactive({ username: '', method: '', nodeId: '' });

const hasFilters = computed(() => Boolean(applied.username || applied.method || applied.nodeId));
const pageStart = computed(() => (total.value === 0 ? 0 : offset.value + 1));
const pageEnd = computed(() => Math.min(offset.value + logs.value.length, total.value));
const canPrev = computed(() => offset.value > 0 && !loading.value);
const canNext = computed(() => offset.value + PAGE_SIZE < total.value && !loading.value);

function errorText(error: unknown, fallback: string): string {
  return error instanceof Error ? error.message : fallback;
}

function roleLabel(role: string): string {
  if (role === 'admin') return '管理员';
  if (role === 'operator') return '运维';
  if (role === 'viewer') return '只读';
  return role || '--';
}

function statusColor(code: number): string {
  if (code < 300) return 'var(--app-accent)';
  if (code < 400) return 'var(--app-text-2)';
  if (code < 500) return 'var(--app-warn)';
  return 'var(--app-danger)';
}

async function load(silent = false) {
  if (!silent) loading.value = true;
  try {
    const result = await api.listAuditLogs({
      limit: PAGE_SIZE,
      offset: offset.value,
      username: applied.username || undefined,
      method: applied.method || undefined,
      nodeId: applied.nodeId || undefined,
    });
    logs.value = result.logs;
    total.value = result.total;
    pageError.value = '';
  } catch (error) {
    pageError.value = errorText(error, '审计日志加载失败');
  } finally {
    loading.value = false;
  }
}

function applyFilters() {
  applied.username = filters.username.trim();
  applied.method = filters.method;
  applied.nodeId = filters.nodeId.trim();
  offset.value = 0;
  void load();
}

function resetFilters() {
  filters.username = '';
  filters.method = '';
  filters.nodeId = '';
  applyFilters();
}

function goPage(delta: number) {
  const next = offset.value + delta * PAGE_SIZE;
  if (next < 0 || next >= total.value) return;
  offset.value = next;
  void load();
}

onMounted(() => {
  void load();
});
</script>

<template>
  <div class="mx-auto max-w-[1680px] px-4 py-5 sm:px-6">
    <div class="mb-4 flex flex-wrap items-center gap-2">
      <h1 class="page-title">审计日志</h1>
      <div class="ml-auto flex items-center gap-1.5">
        <UTooltip text="刷新">
          <UButton color="neutral" variant="outline" square icon="i-lucide-refresh-cw" :loading="loading" aria-label="刷新" @click="load()" />
        </UTooltip>
      </div>
    </div>

    <p v-if="pageError" class="mb-3 flex items-start justify-between gap-3 rounded-[4px] border border-[var(--app-line)] bg-[var(--app-panel)] px-3 py-2 text-[12px] text-[var(--app-danger)]">
      <span class="break-words">{{ pageError }}</span>
      <button type="button" class="shrink-0 text-[var(--app-text-3)] hover:text-[var(--app-text)]" @click="pageError = ''">关闭</button>
    </p>

    <section class="panel mb-4">
      <div class="flex flex-wrap items-end gap-3 px-3.5 py-3">
        <label class="block w-[180px]">
          <span class="field-label mb-1.5 block">用户</span>
          <input v-model="filters.username" class="field-input h-8 text-[12px]" type="text" maxlength="64" :disabled="loading" @keydown.enter.prevent="applyFilters" />
        </label>
        <label class="block w-[128px]">
          <span class="field-label mb-1.5 block">方法</span>
          <select v-model="filters.method" class="field-input h-8 text-[12px]" :disabled="loading">
            <option value="">全部</option>
            <option v-for="method in METHODS" :key="method" :value="method">{{ method }}</option>
          </select>
        </label>
        <label class="block w-[220px]">
          <span class="field-label mb-1.5 block">节点 ID</span>
          <input v-model="filters.nodeId" class="field-input h-8 font-mono text-[12px]" type="text" maxlength="128" :disabled="loading" @keydown.enter.prevent="applyFilters" />
        </label>
        <div class="flex items-center gap-1.5">
          <UButton color="primary" size="sm" icon="i-lucide-search" :loading="loading" @click="applyFilters">查询</UButton>
          <UButton color="neutral" variant="outline" size="sm" :disabled="loading" @click="resetFilters">重置</UButton>
        </div>
      </div>
    </section>

    <section class="panel overflow-hidden">
      <div class="flex h-11 items-center gap-2 border-b border-[var(--app-line)] px-3.5">
        <h2 class="section-title">操作记录</h2>
        <span class="font-mono text-[10.5px] text-[var(--app-text-3)]">{{ total }}</span>
      </div>

      <div v-if="loading && logs.length === 0" class="flex items-center justify-center py-20 text-[12px] text-[var(--app-text-3)]">加载中</div>
      <div v-else-if="logs.length === 0" class="flex flex-col items-center justify-center gap-3 py-20">
        <UIcon name="i-lucide-scroll-text" class="size-6 text-[var(--app-text-3)]" />
        <p class="text-[13px] text-[var(--app-text-2)]">暂无审计日志</p>
        <UButton v-if="hasFilters" color="neutral" variant="outline" @click="resetFilters">重置筛选</UButton>
        <UButton v-else color="neutral" variant="outline" icon="i-lucide-refresh-cw" @click="load()">刷新</UButton>
      </div>
      <div v-else class="overflow-x-auto">
        <table class="data-table min-w-[1080px]">
          <thead>
            <tr>
              <th>时间</th>
              <th>用户</th>
              <th>角色</th>
              <th>动作</th>
              <th>路径</th>
              <th>状态码</th>
              <th>来源 IP</th>
              <th>节点</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="log in logs" :key="log.id">
              <td class="whitespace-nowrap font-mono text-[11px] text-[var(--app-text-2)]">{{ formatDateTime(log.createdAt) }}</td>
              <td class="max-w-[140px] truncate text-[12px] font-medium text-[var(--app-text)]" :title="log.username">{{ log.username || '--' }}</td>
              <td><span class="chip">{{ roleLabel(log.role) }}</span></td>
              <td class="max-w-[240px] truncate font-mono text-[11px] text-[var(--app-text)]" :title="log.action">{{ log.action }}</td>
              <td class="max-w-[260px] truncate font-mono text-[11px] text-[var(--app-text-2)]" :title="log.path">{{ log.path }}</td>
              <td class="whitespace-nowrap font-mono text-[11.5px]" :style="{ color: statusColor(log.statusCode) }">{{ log.statusCode }}</td>
              <td class="whitespace-nowrap font-mono text-[11px] text-[var(--app-text-2)]">{{ log.ip || '--' }}</td>
              <td class="max-w-[140px] truncate font-mono text-[10.5px] text-[var(--app-text-3)]" :title="log.nodeId ?? undefined">{{ log.nodeId ? log.nodeId.slice(0, 8) : '--' }}</td>
            </tr>
          </tbody>
        </table>
      </div>

      <div v-if="total > 0" class="flex flex-wrap items-center gap-2 border-t border-[var(--app-line)] px-3.5 py-2.5">
        <span class="font-mono text-[10.5px] text-[var(--app-text-3)]">{{ pageStart }}–{{ pageEnd }} / {{ total }}</span>
        <div class="ml-auto flex items-center gap-1.5">
          <UButton color="neutral" variant="outline" size="xs" icon="i-lucide-chevron-left" :disabled="!canPrev" @click="goPage(-1)">上一页</UButton>
          <UButton color="neutral" variant="outline" size="xs" trailing-icon="i-lucide-chevron-right" :disabled="!canNext" @click="goPage(1)">下一页</UButton>
        </div>
      </div>
    </section>
  </div>
</template>
