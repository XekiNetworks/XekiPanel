<script setup lang="ts">
import type { Certificate, Site, SiteType } from '@xekipanel/protocol';
import { computed, ref, watch } from 'vue';
import { api } from '@/api';
import { ApiError } from '@/api/http';
import ToggleSwitch from '@/components/ToggleSwitch.vue';

const props = defineProps<{ open: boolean; nodeId: string; site: Site | null }>();
const emit = defineEmits<{ 'update:open': [value: boolean]; done: [] }>();

const isOpen = computed({
  get: () => props.open,
  set: (value: boolean) => emit('update:open', value),
});
const isEdit = computed(() => props.site !== null);

const name = ref('');
const domainsText = ref('');
const type = ref<SiteType>('static');
const root = ref('');
const upstream = ref('');
const ssl = ref(false);
const certificateId = ref('');
const certificates = ref<Certificate[]>([]);
const certificatesLoading = ref(false);
const submitting = ref(false);
const errorMessage = ref('');

const validCertificates = computed(() => certificates.value.filter((cert) => cert.status === 'valid'));
const nameValid = computed(() => /^[a-z0-9][a-z0-9_-]{1,49}$/.test(name.value.trim()));
const domains = computed(() =>
  domainsText.value
    .split(/[\s,，]+/)
    .map((item) => item.trim().toLowerCase())
    .filter((item) => item.length > 0),
);
const canSubmit = computed(() => {
  if (submitting.value || !nameValid.value || domains.value.length === 0) return false;
  if (type.value === 'proxy' && !/^https?:\/\/\S+$/.test(upstream.value.trim())) return false;
  if (ssl.value && !certificateId.value) return false;
  return true;
});

async function initialize() {
  const site = props.site;
  name.value = site?.name ?? '';
  domainsText.value = site?.domains.join('\n') ?? '';
  type.value = site?.type ?? 'static';
  root.value = site?.root ?? '';
  upstream.value = site?.upstream ?? '';
  ssl.value = site?.ssl ?? false;
  certificateId.value = site?.certificateId ?? '';
  submitting.value = false;
  errorMessage.value = '';
  certificatesLoading.value = true;
  try {
    const result = await api.listCertificates();
    if (props.open) certificates.value = result.certificates;
  } catch {
    certificates.value = [];
  } finally {
    certificatesLoading.value = false;
  }
}

watch(
  () => props.open,
  (open) => {
    if (open) void initialize();
  },
);

async function submit() {
  if (!canSubmit.value) return;
  errorMessage.value = '';
  submitting.value = true;
  try {
    const input = {
      name: name.value.trim(),
      domains: domains.value,
      type: type.value,
      root: type.value === 'static' ? root.value.trim() : '',
      upstream: type.value === 'proxy' ? upstream.value.trim() : '',
      ssl: ssl.value,
      certificateId: ssl.value ? certificateId.value : null,
    };
    if (props.site) await api.updateSite(props.site.id, input);
    else await api.createSite(props.nodeId, input);
    emit('done');
    isOpen.value = false;
  } catch (error) {
    if (error instanceof ApiError && (error.code === 'site_apply_failed' || error.code === 'site_config_conflict')) {
      // The record is saved with error status; close so the list can show the failed validation or merge state.
      emit('done');
      isOpen.value = false;
      return;
    }
    errorMessage.value = error instanceof Error ? error.message : '保存站点失败';
  } finally {
    submitting.value = false;
  }
}
</script>

<template>
  <UModal
    v-model:open="isOpen"
    :ui="{
      content: 'flex max-h-[88vh] w-[94vw] max-w-[620px] flex-col overflow-hidden p-0',
      header: 'p-0',
      body: 'min-h-0 flex-1 overflow-y-auto p-0',
      footer: 'border-t border-[var(--app-line)] px-4 py-3',
    }"
  >
    <template #header="{ close }">
      <div class="flex w-full items-center justify-between border-b border-[var(--app-line)] py-3 pl-4 pr-2">
        <h2 class="text-[14px] font-semibold text-[var(--app-text)]">{{ isEdit ? '编辑站点' : '新建站点' }}</h2>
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
        <div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <label class="block">
            <span class="field-label mb-1.5 block">站点名</span>
            <input
              v-model="name"
              class="field-input font-mono text-[12px]"
              maxlength="50"
              placeholder="example-web"
              :disabled="submitting"
              :class="name && !nameValid ? '!border-[var(--app-danger)]' : ''"
            />
          </label>
          <div class="block">
            <span class="field-label mb-1.5 block">类型</span>
            <div class="segmented w-full">
              <button type="button" class="flex-1" :data-active="type === 'static'" :disabled="submitting" @click="type = 'static'">静态站点</button>
              <button type="button" class="flex-1" :data-active="type === 'proxy'" :disabled="submitting" @click="type = 'proxy'">反向代理</button>
            </div>
          </div>
        </div>

        <label class="block">
          <span class="field-label mb-1.5 block">域名（每行一个，支持泛解析 *.example.com）</span>
          <textarea
            v-model="domainsText"
            class="field-input block h-[76px] resize-y py-2 font-mono text-[12px] leading-relaxed"
            placeholder="example.com&#10;www.example.com"
            spellcheck="false"
            :disabled="submitting"
          />
        </label>

        <label v-if="type === 'static'" class="block">
          <span class="field-label mb-1.5 block">静态目录</span>
          <input
            v-model="root"
            class="field-input font-mono text-[12px]"
            :placeholder="`/var/www/${name.trim() || 'site'}`"
            spellcheck="false"
            :disabled="submitting"
          />
        </label>
        <label v-else class="block">
          <span class="field-label mb-1.5 block">上游地址</span>
          <input
            v-model="upstream"
            class="field-input font-mono text-[12px]"
            placeholder="http://127.0.0.1:8080"
            spellcheck="false"
            :disabled="submitting"
          />
        </label>

        <div class="space-y-3 rounded-[6px] border border-[var(--app-line)] bg-[var(--app-panel-2)] px-3 py-3">
          <div class="flex items-center justify-between">
            <span class="text-[12.5px] text-[var(--app-text)]">HTTPS</span>
            <ToggleSwitch v-model="ssl" :disabled="submitting" label="启用 HTTPS" />
          </div>
          <label v-if="ssl" class="block">
            <span class="field-label mb-1.5 block">证书</span>
            <select v-model="certificateId" class="field-input text-[12px]" :disabled="submitting || certificatesLoading">
              <option value="">{{ certificatesLoading ? '加载中' : '选择证书' }}</option>
              <option v-for="cert in validCertificates" :key="cert.id" :value="cert.id">
                {{ cert.name }} · {{ cert.domains.join(', ') }}
              </option>
            </select>
            <RouterLink v-if="!certificatesLoading && validCertificates.length === 0" to="/certificates" class="mt-1.5 inline-block text-[11.5px] text-[var(--app-accent)]">
              前往证书中心
            </RouterLink>
          </label>
        </div>

        <p v-if="errorMessage" class="whitespace-pre-wrap break-words rounded-[4px] border border-[var(--app-line)] bg-[var(--app-danger-soft)] px-3 py-2 font-mono text-[11px] leading-relaxed text-[var(--app-danger)]">{{ errorMessage }}</p>
      </div>
    </template>

    <template #footer>
      <div class="flex w-full items-center justify-end gap-2">
        <UButton color="neutral" variant="ghost" :disabled="submitting" @click="isOpen = false">取消</UButton>
        <UButton color="primary" icon="i-lucide-check" :loading="submitting" :disabled="!canSubmit" @click="submit">
          {{ isEdit ? '保存并应用' : '创建并应用' }}
        </UButton>
      </div>
    </template>
  </UModal>
</template>
