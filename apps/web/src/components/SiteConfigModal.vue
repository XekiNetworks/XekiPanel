<script setup lang="ts">
import type { Site, SiteConfigView } from '@xekipanel/protocol';
import { computed, ref, watch } from 'vue';
import { api } from '@/api';
import CodeEditor from '@/components/CodeEditor.vue';

const props = defineProps<{ open: boolean; site: Site | null; nodeOnline: boolean; runtimeRunning: boolean }>();
const emit = defineEmits<{ 'update:open': [value: boolean]; saved: [] }>();

const loading = ref(false);
const saving = ref(false);
const resetting = ref(false);
const loadError = ref('');
const actionError = ref('');
const notice = ref('');
const config = ref<SiteConfigView | null>(null);
const content = ref('');
const savedContent = ref('');
const showGenerated = ref(false);
const discardOpen = ref(false);
const resetOpen = ref(false);

const dirty = computed(() => config.value !== null && content.value !== savedContent.value);
const canApply = computed(() => {
  const site = props.site;
  const current = config.value;
  return Boolean(
    site &&
      current &&
      props.nodeOnline &&
      props.runtimeRunning &&
      site.enabled &&
      (dirty.value || current.conflict),
  );
});
const saveBlockedReason = computed(() => {
  if (!props.site?.enabled) return '站点已停用，请先启用站点';
  if (!props.nodeOnline) return '节点离线，无法校验和应用配置';
  if (!props.runtimeRunning) return 'Web 运行时未运行';
  return '';
});
const engineLabel = computed(() => {
  switch (config.value?.engine) {
    case 'openresty':
      return 'OpenResty';
    case 'caddy':
      return 'Caddy';
    default:
      return 'Nginx';
  }
});
const engineHint = computed(() => {
  switch (config.value?.engine) {
    case 'caddy':
      return 'Caddy 站点文件由根 Caddyfile 顶层导入，请编写完整站点块；删除 ACME 验证路径会影响证书续期。';
    case 'openresty':
      return 'OpenResty 站点文件位于 http 上下文，不要写入 events 或 http 顶层块；删除 ACME 验证路径会影响证书续期。';
    default:
      return 'Nginx 站点文件位于 http 上下文，不要写入 events 或 http 顶层块；删除 ACME 验证路径会影响证书续期。';
  }
});
const hasCustom = computed(() => config.value?.custom !== null && config.value?.custom !== undefined);

function resetState() {
  loading.value = false;
  saving.value = false;
  resetting.value = false;
  loadError.value = '';
  actionError.value = '';
  notice.value = '';
  config.value = null;
  content.value = '';
  savedContent.value = '';
  showGenerated.value = false;
  discardOpen.value = false;
  resetOpen.value = false;
}

async function loadConfig(keepNotice = '') {
  const site = props.site;
  if (!site) return;
  loading.value = true;
  loadError.value = '';
  actionError.value = '';
  if (!keepNotice) notice.value = '';
  try {
    const result = await api.getSiteConfig(site.id);
    if (!props.open || props.site?.id !== site.id) return;
    config.value = result.config;
    const initial = result.config.effective ?? result.config.custom ?? result.config.generated;
    content.value = initial;
    savedContent.value = initial;
  } catch (error) {
    loadError.value = error instanceof Error ? error.message : '配置加载失败';
  } finally {
    loading.value = false;
  }
}

watch(
  () => props.open,
  (open) => {
    if (!open) {
      resetState();
      return;
    }
    resetState();
    void loadConfig();
  },
);

function requestClose() {
  if (saving.value || resetting.value) return;
  if (dirty.value) {
    discardOpen.value = true;
    return;
  }
  emit('update:open', false);
}

function discardAndClose() {
  discardOpen.value = false;
  emit('update:open', false);
}

async function save() {
  const site = props.site;
  const current = config.value;
  if (!site || !current || saving.value || !canApply.value) return;
  saving.value = true;
  actionError.value = '';
  notice.value = '';
  const snapshot = content.value;
  try {
    await api.saveSiteConfig(site.id, {
      content: snapshot,
      expectedRevision: current.revision,
      baseHash: current.baseHash,
    });
    savedContent.value = snapshot;
    emit('saved');
    await loadConfig('配置已保存并应用');
  } catch (error) {
    actionError.value = error instanceof Error ? error.message : '保存配置失败';
  } finally {
    saving.value = false;
  }
}

async function resetToGenerated() {
  const site = props.site;
  const current = config.value;
  if (!site || !current || resetting.value || !props.nodeOnline || !props.runtimeRunning || !site.enabled) return;
  resetting.value = true;
  actionError.value = '';
  notice.value = '';
  try {
    await api.resetSiteConfig(site.id, { expectedRevision: current.revision });
    resetOpen.value = false;
    emit('saved');
    await loadConfig('已恢复为自动生成配置');
  } catch (error) {
    actionError.value = error instanceof Error ? error.message : '恢复自动生成配置失败';
    resetOpen.value = false;
  } finally {
    resetting.value = false;
  }
}

function reloadConfig() {
  void loadConfig();
}
</script>

<template>
  <UModal
    :open="props.open"
    @update:open="(value: boolean) => (value ? undefined : requestClose())"
    :ui="{
      content: 'flex max-h-[90vh] w-[96vw] max-w-[980px] flex-col overflow-hidden p-0',
      header: 'p-0',
      body: 'min-h-0 flex-1 overflow-hidden p-0',
      footer: 'border-t border-[var(--app-line)] px-4 py-3',
    }"
  >
    <template #header="{ close }">
      <div class="flex w-full items-center justify-between gap-3 border-b border-[var(--app-line)] py-3 pl-4 pr-2">
        <div class="min-w-0">
          <h2 class="truncate text-[14px] font-semibold text-[var(--app-text)]">编辑配置 · {{ site?.name }}</h2>
          <div class="mt-1 flex flex-wrap items-center gap-1.5">
            <span class="chip">{{ engineLabel }}</span>
            <span v-if="hasCustom" class="chip">已定制</span>
            <span v-if="config?.conflict" class="font-mono text-[10.5px] text-[var(--app-danger)]">需要合并</span>
          </div>
        </div>
        <UButton color="neutral" variant="ghost" square size="sm" icon="i-lucide-x" aria-label="关闭" :disabled="saving || resetting" @click="close" />
      </div>
    </template>

    <template #body>
      <div class="flex h-[62vh] min-h-[420px] flex-col">
        <div class="flex flex-wrap items-center gap-2 border-b border-[var(--app-line)] px-4 py-2">
          <p class="min-w-0 flex-1 text-[11.5px] leading-5 text-[var(--app-text-3)]">
            基于自动生成配置修改。结构化字段变化时会自动合并；同一区域被双方修改时需在此手动解决。
          </p>
          <UButton
            v-if="config"
            color="neutral"
            variant="outline"
            size="xs"
            :icon="showGenerated ? 'i-lucide-eye-off' : 'i-lucide-code'"
            @click="showGenerated = !showGenerated"
          >
            {{ showGenerated ? '隐藏自动生成配置' : '查看自动生成配置' }}
          </UButton>
        </div>

        <div
          v-if="config?.conflict"
          class="border-b border-[var(--app-line)] bg-[var(--app-danger-soft)] px-4 py-2.5 text-[12px] leading-5 text-[var(--app-danger)]"
        >
          自动生成配置与你的修改存在冲突。请对照自动生成配置调整下方内容，然后点击“解决冲突并应用”。节点当前仍运行冲突前的旧配置。
        </div>

        <div
          v-else-if="hasCustom"
          class="border-b border-[var(--app-line)] bg-[var(--app-panel-2)] px-4 py-2.5 text-[11.5px] leading-5 text-[var(--app-text-2)]"
        >
          当前配置包含自定义修改。表单字段更新时会自动合并，重叠部分以自动生成配置为准。
        </div>

        <div
          v-if="saveBlockedReason"
          class="border-b border-[var(--app-line)] bg-[var(--app-panel-2)] px-4 py-2.5 text-[11.5px] text-[var(--app-warn)]"
        >
          {{ saveBlockedReason }}，当前仅可查看。
        </div>

        <div v-if="loading" class="flex flex-1 items-center justify-center text-[12px] text-[var(--app-text-3)]">加载配置中</div>

        <div v-else-if="loadError" class="flex flex-1 flex-col items-center justify-center gap-3 px-4">
          <p class="max-w-[520px] break-words text-center text-[12.5px] text-[var(--app-text-2)]">{{ loadError }}</p>
          <UButton color="neutral" variant="outline" icon="i-lucide-refresh-cw" @click="reloadConfig">重新加载</UButton>
        </div>

        <template v-else>
          <div v-if="showGenerated && config" class="border-b border-[var(--app-line)] bg-[var(--app-panel-2)]">
            <div class="flex items-center justify-between px-4 pt-2.5">
              <span class="field-label">当前自动生成配置</span>
              <button type="button" class="text-[11px] text-[var(--app-text-3)] hover:text-[var(--app-text)]" @click="showGenerated = false">收起</button>
            </div>
            <pre class="mx-4 mb-3 mt-2 max-h-[220px] overflow-auto whitespace-pre rounded-[4px] border border-[var(--app-line)] bg-[var(--app-panel)] p-3 font-mono text-[11.5px] leading-5 text-[var(--app-text-2)]">{{ config.generated }}</pre>
          </div>

          <div class="flex min-h-0 flex-1 flex-col">
            <div class="px-4 pt-2.5">
              <span class="field-label">可编辑配置</span>
              <p class="mt-0.5 truncate text-[10.5px] text-[var(--app-text-3)]" :title="engineHint">{{ engineHint }}</p>
            </div>
            <div class="relative mx-4 mb-3 mt-2 min-h-0 flex-1 overflow-hidden rounded-[4px] border border-[var(--app-line)]">
              <CodeEditor v-model="content" language="plaintext" aria-label="站点配置编辑器" @save="save" />
            </div>
          </div>
        </template>
      </div>
    </template>

    <template #footer>
      <div class="flex w-full flex-wrap items-center gap-2">
        <p v-if="actionError" class="min-w-[200px] flex-1 whitespace-pre-wrap break-words rounded-[4px] border border-[var(--app-line)] bg-[var(--app-danger-soft)] px-3 py-2 font-mono text-[11px] leading-relaxed text-[var(--app-danger)]">{{ actionError }}</p>
        <p v-else-if="notice" class="flex-1 text-[11.5px] text-[var(--app-accent)]">{{ notice }}</p>
        <div v-else class="flex-1" />
        <UButton
          v-if="hasCustom"
          color="neutral"
          variant="outline"
          icon="i-lucide-rotate-ccw"
          :disabled="saving || resetting || !nodeOnline || !runtimeRunning || !site?.enabled"
          @click="resetOpen = true"
        >
          恢复自动生成
        </UButton>
        <UButton color="neutral" variant="ghost" :disabled="saving || resetting" @click="requestClose">关闭</UButton>
        <UButton color="primary" icon="i-lucide-check" :loading="saving" :disabled="!canApply || resetting" @click="save">
          {{ config?.conflict ? '解决冲突并应用' : '保存并应用' }}
        </UButton>
      </div>
    </template>
  </UModal>

  <UModal v-model:open="discardOpen" :ui="{ content: 'w-[92vw] max-w-[420px] p-0', header: 'p-0', body: 'p-0', footer: 'border-t border-[var(--app-line)] px-4 py-3' }">
    <template #header="{ close }">
      <div class="flex w-full items-center justify-between border-b border-[var(--app-line)] py-3 pl-4 pr-2">
        <h2 class="text-[14px] font-semibold text-[var(--app-text)]">放弃未保存的修改？</h2>
        <UButton color="neutral" variant="ghost" square size="sm" icon="i-lucide-x" aria-label="关闭" @click="close" />
      </div>
    </template>
    <template #body>
      <p class="px-4 py-4 text-[12.5px] leading-6 text-[var(--app-text-2)]">编辑器中有尚未应用的修改，关闭后这些修改将丢失。</p>
    </template>
    <template #footer>
      <div class="flex w-full justify-end gap-2">
        <UButton color="neutral" variant="ghost" @click="discardOpen = false">继续编辑</UButton>
        <UButton color="error" @click="discardAndClose">放弃并关闭</UButton>
      </div>
    </template>
  </UModal>

  <UModal v-model:open="resetOpen" :ui="{ content: 'w-[92vw] max-w-[440px] p-0', header: 'p-0', body: 'p-0', footer: 'border-t border-[var(--app-line)] px-4 py-3' }">
    <template #header="{ close }">
      <div class="flex w-full items-center justify-between border-b border-[var(--app-line)] py-3 pl-4 pr-2">
        <h2 class="text-[14px] font-semibold text-[var(--app-text)]">恢复自动生成配置</h2>
        <UButton color="neutral" variant="ghost" square size="sm" icon="i-lucide-x" aria-label="关闭" :disabled="resetting" @click="close" />
      </div>
    </template>
    <template #body>
      <p class="px-4 py-4 text-[12.5px] leading-6 text-[var(--app-text-2)]">将丢弃当前的配置修改，并根据站点字段重新生成、应用配置。此操作不可撤销。</p>
    </template>
    <template #footer>
      <div class="flex w-full justify-end gap-2">
        <UButton color="neutral" variant="ghost" :disabled="resetting" @click="resetOpen = false">取消</UButton>
        <UButton color="error" icon="i-lucide-rotate-ccw" :loading="resetting" @click="resetToGenerated">恢复自动生成</UButton>
      </div>
    </template>
  </UModal>
</template>
