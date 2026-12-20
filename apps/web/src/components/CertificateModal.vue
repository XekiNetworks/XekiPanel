<script setup lang="ts">
import type { Certificate, CertificateDetail, DnsProvider } from '@xekipanel/protocol';
import { computed, ref, watch } from 'vue';
import { api } from '@/api';
import { useNodesStore } from '@/stores/nodes';
import { formatDateTime } from '@/utils/format';

type CreateKind = 'http-01' | 'dns-auto' | 'dns-manual' | 'upload';
type AutoProvider = Exclude<DnsProvider, 'manual'>;

const props = defineProps<{ open: boolean; target: Certificate | null }>();
const emit = defineEmits<{ 'update:open': [value: boolean]; done: [] }>();

const nodesStore = useNodesStore();
const isOpen = computed({
  get: () => props.open,
  set: (value: boolean) => emit('update:open', value),
});
const detailMode = computed(() => props.target !== null);

const kind = ref<CreateKind>('http-01');
const name = ref('');
const domainsText = ref('');
const nodeId = ref('');
const provider = ref<AutoProvider>('cloudflare');
const apiToken = ref('');
const accessKeyId = ref('');
const accessKeySecret = ref('');
const secretId = ref('');
const secretKey = ref('');
const autoRenew = ref(true);
const certPem = ref('');
const keyPem = ref('');
const submitting = ref(false);
const verifying = ref(false);
const loadingDetail = ref(false);
const errorMessage = ref('');
const detail = ref<CertificateDetail | null>(null);
const copiedKey = ref('');

const domains = computed(() =>
  domainsText.value
    .split(/[\s,，]+/)
    .map((item) => item.trim().toLowerCase())
    .filter((item) => item.length > 0),
);
const canSubmit = computed(() => {
  if (submitting.value) return false;
  if (name.value.trim().length === 0) return false;
  if (kind.value === 'upload') return certPem.value.trim().length > 0 && keyPem.value.trim().length > 0;
  if (domains.value.length === 0) return false;
  if (kind.value === 'http-01') return nodeId.value.length > 0;
  if (kind.value === 'dns-auto') {
    if (provider.value === 'cloudflare') return apiToken.value.trim().length > 0;
    if (provider.value === 'aliyun') return accessKeyId.value.trim().length > 0 && accessKeySecret.value.trim().length > 0;
    return secretId.value.trim().length > 0 && secretKey.value.trim().length > 0;
  }
  return true;
});
const challenges = computed(() => detail.value?.challenges ?? []);
const canVerify = computed(
  () => detail.value !== null && detail.value.status === 'pending' && detail.value.challenges.length > 0 && !verifying.value,
);

function resetForm() {
  kind.value = 'http-01';
  name.value = '';
  domainsText.value = '';
  nodeId.value = '';
  provider.value = 'cloudflare';
  apiToken.value = '';
  accessKeyId.value = '';
  accessKeySecret.value = '';
  secretId.value = '';
  secretKey.value = '';
  autoRenew.value = true;
  certPem.value = '';
  keyPem.value = '';
  errorMessage.value = '';
  submitting.value = false;
  verifying.value = false;
  copiedKey.value = '';
  detail.value = null;
}

async function loadDetail(id: string) {
  loadingDetail.value = true;
  errorMessage.value = '';
  try {
    const result = await api.getCertificate(id);
    if (props.open) detail.value = result.certificate;
  } catch (error) {
    errorMessage.value = error instanceof Error ? error.message : '证书详情加载失败';
  } finally {
    loadingDetail.value = false;
  }
}

watch(
  () => [props.open, props.target] as const,
  () => {
    if (!props.open) return;
    resetForm();
    if (props.target) {
      detail.value = { ...props.target, certPem: '', challenges: [], deployments: [] };
      void loadDetail(props.target.id);
    }
  },
);

function credentials(): Record<string, string> {
  if (provider.value === 'cloudflare') return { apiToken: apiToken.value.trim() };
  if (provider.value === 'aliyun') return { accessKeyId: accessKeyId.value.trim(), accessKeySecret: accessKeySecret.value.trim() };
  return { secretId: secretId.value.trim(), secretKey: secretKey.value.trim() };
}

async function submit() {
  if (!canSubmit.value) return;
  errorMessage.value = '';
  submitting.value = true;
  try {
    let result: CertificateDetail;
    if (kind.value === 'upload') {
      result = (await api.uploadCertificate({ name: name.value.trim(), certPem: certPem.value.trim(), keyPem: keyPem.value.trim() })).certificate;
    } else if (kind.value === 'http-01') {
      result = (
        await api.createCertificate({
          name: name.value.trim(),
          domains: domains.value,
          method: 'http-01',
          nodeId: nodeId.value,
          autoRenew: autoRenew.value,
        })
      ).certificate;
    } else if (kind.value === 'dns-auto') {
      result = (
        await api.createCertificate({
          name: name.value.trim(),
          domains: domains.value,
          method: 'dns-01',
          dnsProvider: provider.value,
          credentials: credentials(),
          autoRenew: autoRenew.value,
        })
      ).certificate;
    } else {
      result = (
        await api.createCertificate({
          name: name.value.trim(),
          domains: domains.value,
          method: 'dns-01',
          dnsProvider: 'manual',
          autoRenew: false,
        })
      ).certificate;
    }
    if (result.status === 'pending') {
      detail.value = result;
      emit('done');
      return;
    }
    emit('done');
    isOpen.value = false;
  } catch (error) {
    // A manual DNS order may already exist even when verification reports an error; refresh its state.
    errorMessage.value = error instanceof Error ? error.message : '证书申请失败';
    if (props.open && kind.value === 'dns-manual' && props.target === null) {
      try {
        const list = await api.listCertificates();
        const pending = list.certificates.find(
          (item) => item.name === name.value.trim() && item.status === 'pending' && item.method === 'dns-01' && item.dnsProvider === 'manual',
        );
        if (pending) {
          detail.value = (await api.getCertificate(pending.id)).certificate;
          emit('done');
        }
      } catch {
        // Keep the original error message.
      }
    }
  } finally {
    submitting.value = false;
  }
}

async function verifyPending() {
  const current = detail.value;
  if (!current || verifying.value) return;
  errorMessage.value = '';
  verifying.value = true;
  try {
    const result = await api.verifyCertificate(current.id);
    detail.value = result.certificate;
    emit('done');
    if (result.certificate.status === 'valid') isOpen.value = false;
  } catch (error) {
    errorMessage.value = error instanceof Error ? error.message : '证书验证失败';
    try {
      detail.value = (await api.getCertificate(current.id)).certificate;
    } catch {
      // Keep the error message.
    }
    emit('done');
  } finally {
    verifying.value = false;
  }
}

async function copyText(key: string, value: string) {
  try {
    await navigator.clipboard.writeText(value);
    copiedKey.value = key;
    setTimeout(() => {
      if (copiedKey.value === key) copiedKey.value = '';
    }, 1400);
  } catch {
    // Clipboard access can be blocked; the value stays selectable in the table.
  }
}

async function readFile(event: Event, target: 'cert' | 'key') {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  if (!file) return;
  try {
    const text = await file.text();
    if (target === 'cert') certPem.value = text;
    else keyPem.value = text;
  } catch {
    errorMessage.value = '无法读取所选文件';
  } finally {
    input.value = '';
  }
}

function statusLabel(status: string): string {
  switch (status) {
    case 'valid':
      return '有效';
    case 'pending':
      return '待验证';
    case 'expired':
      return '已过期';
    case 'error':
      return '异常';
    default:
      return status;
  }
}

function statusColor(status: string): string {
  if (status === 'valid') return 'var(--app-accent)';
  if (status === 'expired' || status === 'error') return 'var(--app-danger)';
  return 'var(--app-warn)';
}
</script>

<template>
  <UModal
    v-model:open="isOpen"
    :ui="{
      content: 'flex max-h-[88vh] w-[94vw] max-w-[680px] flex-col overflow-hidden p-0',
      header: 'p-0',
      body: 'min-h-0 flex-1 overflow-y-auto p-0',
      footer: 'border-t border-[var(--app-line)] px-4 py-3',
    }"
  >
    <template #header="{ close }">
      <div class="flex w-full items-center justify-between border-b border-[var(--app-line)] py-3 pl-4 pr-2">
        <h2 class="text-[14px] font-semibold text-[var(--app-text)]">{{ detailMode ? '证书详情' : '申请证书' }}</h2>
        <UButton color="neutral" variant="ghost" square size="sm" icon="i-lucide-x" aria-label="关闭" :disabled="submitting || verifying" @click="close" />
      </div>
    </template>

    <template #body>
      <div
        v-motion
        :initial="{ opacity: 0, y: 4 }"
        :enter="{ opacity: 1, y: 0, transition: { duration: 180, ease: 'easeOut' } }"
        class="space-y-3.5 px-4 py-4"
      >
        <template v-if="detailMode">
          <div v-if="loadingDetail && !detail" class="py-10 text-center text-[12px] text-[var(--app-text-3)]">加载中</div>
          <template v-else-if="detail">
            <div class="rounded-[6px] border border-[var(--app-line)] bg-[var(--app-panel-2)] px-3 py-3">
              <div class="flex flex-wrap items-center gap-2">
                <span class="text-[13px] font-medium text-[var(--app-text)]">{{ detail.name }}</span>
                <span class="inline-flex items-center gap-1.5 font-mono text-[11px]" :style="{ color: statusColor(detail.status) }">
                  <span class="size-1.5 rounded-full" :style="{ backgroundColor: statusColor(detail.status) }" />
                  {{ statusLabel(detail.status) }}
                </span>
              </div>
              <p class="mt-1.5 break-all font-mono text-[11px] text-[var(--app-text-2)]">{{ detail.domains.join(', ') }}</p>
              <p class="mt-1 font-mono text-[10.5px] text-[var(--app-text-3)]">
                {{ detail.expiresAt ? `到期 ${formatDateTime(detail.expiresAt)}` : '尚未签发' }}
                <span v-if="detail.issuedAt"> · 签发 {{ formatDateTime(detail.issuedAt) }}</span>
              </p>
              <p v-if="detail.lastError" class="mt-1.5 break-words font-mono text-[11px] text-[var(--app-danger)]">{{ detail.lastError }}</p>
            </div>

            <div v-if="challenges.length > 0" class="space-y-2">
              <p class="text-[12px] text-[var(--app-text-2)]">为下列域名添加 TXT 记录，等待生效后点击验证。</p>
              <div class="overflow-hidden rounded-[4px] border border-[var(--app-line)]">
                <table class="data-table">
                  <thead>
                    <tr>
                      <th>域名</th>
                      <th>主机记录</th>
                      <th>记录值</th>
                    </tr>
                  </thead>
                  <tbody>
                    <tr v-for="(challenge, index) in challenges" :key="`${challenge.fqdn}-${index}`">
                      <td class="font-mono text-[11px]">{{ challenge.domain }}</td>
                      <td>
                        <button type="button" class="inline-flex items-center gap-1 font-mono text-[11px] text-[var(--app-text-2)] hover:text-[var(--app-text)]" @click="copyText(`host-${index}`, challenge.fqdn)">
                          {{ challenge.fqdn }}
                          <UIcon :name="copiedKey === `host-${index}` ? 'i-lucide-check' : 'i-lucide-copy'" class="size-3 text-[var(--app-text-3)]" />
                        </button>
                      </td>
                      <td>
                        <button type="button" class="flex max-w-[300px] items-center gap-1 text-left font-mono text-[11px] text-[var(--app-text-2)] hover:text-[var(--app-text)]" @click="copyText(`value-${index}`, challenge.value)">
                          <span class="truncate">{{ challenge.value }}</span>
                          <UIcon :name="copiedKey === `value-${index}` ? 'i-lucide-check' : 'i-lucide-copy'" class="size-3 shrink-0 text-[var(--app-text-3)]" />
                        </button>
                      </td>
                    </tr>
                  </tbody>
                </table>
              </div>
            </div>

            <div v-if="detail.deployments.length > 0" class="rounded-[6px] border border-[var(--app-line)] px-3 py-2.5">
              <p class="field-label mb-1.5">已分发节点</p>
              <div v-for="item in detail.deployments" :key="item.nodeId" class="flex items-center justify-between py-1 text-[11.5px]">
                <span class="font-mono text-[var(--app-text-2)]">{{ nodesStore.nodeById(item.nodeId)?.name ?? item.nodeId }}</span>
                <span class="font-mono text-[10.5px] text-[var(--app-text-3)]">{{ formatDateTime(item.deployedAt) }}</span>
              </div>
            </div>
          </template>
        </template>

        <template v-else-if="detail && challenges.length > 0">
          <p class="text-[12px] text-[var(--app-text-2)]">为下列域名添加 TXT 记录，等待生效后点击验证。</p>
          <div class="overflow-hidden rounded-[4px] border border-[var(--app-line)]">
            <table class="data-table">
              <thead>
                <tr>
                  <th>主机记录</th>
                  <th>记录值</th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="(challenge, index) in challenges" :key="`${challenge.fqdn}-${index}`">
                  <td>
                    <button type="button" class="inline-flex items-center gap-1 font-mono text-[11px] text-[var(--app-text-2)] hover:text-[var(--app-text)]" @click="copyText(`host-${index}`, challenge.fqdn)">
                      {{ challenge.fqdn }}
                      <UIcon :name="copiedKey === `host-${index}` ? 'i-lucide-check' : 'i-lucide-copy'" class="size-3 text-[var(--app-text-3)]" />
                    </button>
                  </td>
                  <td>
                    <button type="button" class="flex max-w-[320px] items-center gap-1 text-left font-mono text-[11px] text-[var(--app-text-2)] hover:text-[var(--app-text)]" @click="copyText(`value-${index}`, challenge.value)">
                      <span class="truncate">{{ challenge.value }}</span>
                      <UIcon :name="copiedKey === `value-${index}` ? 'i-lucide-check' : 'i-lucide-copy'" class="size-3 shrink-0 text-[var(--app-text-3)]" />
                    </button>
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
        </template>

        <template v-else>
          <div class="segmented w-full">
            <button type="button" class="flex-1" :data-active="kind === 'http-01'" :disabled="submitting" @click="kind = 'http-01'">HTTP-01</button>
            <button type="button" class="flex-1" :data-active="kind === 'dns-auto'" :disabled="submitting" @click="kind = 'dns-auto'">DNS 自动</button>
            <button type="button" class="flex-1" :data-active="kind === 'dns-manual'" :disabled="submitting" @click="kind = 'dns-manual'">DNS 手动</button>
            <button type="button" class="flex-1" :data-active="kind === 'upload'" :disabled="submitting" @click="kind = 'upload'">上传证书</button>
          </div>

          <label class="block">
            <span class="field-label mb-1.5 block">名称</span>
            <input v-model="name" class="field-input text-[12.5px]" maxlength="80" placeholder="example.com 通配符" :disabled="submitting" />
          </label>

          <template v-if="kind !== 'upload'">
            <label class="block">
              <span class="field-label mb-1.5 block">域名（每行一个，支持泛域名 *.example.com）</span>
              <textarea
                v-model="domainsText"
                class="field-input block h-[72px] resize-y py-2 font-mono text-[12px] leading-relaxed"
                placeholder="example.com&#10;*.example.com"
                spellcheck="false"
                :disabled="submitting"
              />
            </label>

            <label v-if="kind === 'http-01'" class="block">
              <span class="field-label mb-1.5 block">验证节点</span>
              <select v-model="nodeId" class="field-input text-[12px]" :disabled="submitting">
                <option value="">{{ nodesStore.nodes.length === 0 ? '暂无节点' : '选择节点' }}</option>
                <option v-for="item in nodesStore.nodes" :key="item.id" :value="item.id">
                  {{ item.name }} · {{ item.status === 'online' ? '在线' : '离线' }}
                </option>
              </select>
            </label>

            <template v-if="kind === 'dns-auto'">
              <label class="block">
                <span class="field-label mb-1.5 block">DNS 服务商</span>
                <select v-model="provider" class="field-input text-[12px]" :disabled="submitting">
                  <option value="cloudflare">Cloudflare</option>
                  <option value="aliyun">阿里云 DNS</option>
                  <option value="dnspod">腾讯云 DNSPod</option>
                </select>
              </label>
              <template v-if="provider === 'cloudflare'">
                <label class="block">
                  <span class="field-label mb-1.5 block">API Token</span>
                  <input v-model="apiToken" type="password" class="field-input font-mono text-[12px]" autocomplete="off" spellcheck="false" :disabled="submitting" />
                </label>
              </template>
              <template v-else-if="provider === 'aliyun'">
                <label class="block">
                  <span class="field-label mb-1.5 block">AccessKey ID</span>
                  <input v-model="accessKeyId" class="field-input font-mono text-[12px]" autocomplete="off" spellcheck="false" :disabled="submitting" />
                </label>
                <label class="block">
                  <span class="field-label mb-1.5 block">AccessKey Secret</span>
                  <input v-model="accessKeySecret" type="password" class="field-input font-mono text-[12px]" autocomplete="off" spellcheck="false" :disabled="submitting" />
                </label>
              </template>
              <template v-else>
                <label class="block">
                  <span class="field-label mb-1.5 block">SecretId</span>
                  <input v-model="secretId" class="field-input font-mono text-[12px]" autocomplete="off" spellcheck="false" :disabled="submitting" />
                </label>
                <label class="block">
                  <span class="field-label mb-1.5 block">SecretKey</span>
                  <input v-model="secretKey" type="password" class="field-input font-mono text-[12px]" autocomplete="off" spellcheck="false" :disabled="submitting" />
                </label>
              </template>
            </template>

            <label v-if="kind === 'http-01' || kind === 'dns-auto'" class="flex items-center gap-2 text-[12.5px] text-[var(--app-text-2)]">
              <input v-model="autoRenew" type="checkbox" class="accent-[var(--app-accent)]" :disabled="submitting" />
              到期前自动续期
            </label>
          </template>

          <template v-else>
            <label class="block">
              <span class="field-label mb-1.5 block">证书链 PEM</span>
              <input type="file" accept=".pem,.crt,.cer" class="mb-1.5 block w-full text-[11px] text-[var(--app-text-3)]" :disabled="submitting" @change="readFile($event, 'cert')" />
              <textarea
                v-model="certPem"
                class="field-input block h-[120px] resize-y py-2 font-mono text-[11px] leading-relaxed"
                placeholder="-----BEGIN CERTIFICATE-----"
                spellcheck="false"
                :disabled="submitting"
              />
            </label>
            <label class="block">
              <span class="field-label mb-1.5 block">私钥 PEM</span>
              <input type="file" accept=".pem,.key" class="mb-1.5 block w-full text-[11px] text-[var(--app-text-3)]" :disabled="submitting" @change="readFile($event, 'key')" />
              <textarea
                v-model="keyPem"
                class="field-input block h-[110px] resize-y py-2 font-mono text-[11px] leading-relaxed"
                placeholder="-----BEGIN PRIVATE KEY-----"
                spellcheck="false"
                :disabled="submitting"
              />
            </label>
          </template>

        </template>

        <p v-if="errorMessage" class="max-h-[160px] overflow-y-auto whitespace-pre-wrap break-words rounded-[4px] border border-[var(--app-line)] bg-[var(--app-danger-soft)] px-3 py-2 font-mono text-[11px] leading-relaxed text-[var(--app-danger)]">{{ errorMessage }}</p>
      </div>
    </template>

    <template #footer>
      <div class="flex w-full items-center justify-end gap-2">
        <template v-if="detailMode">
          <UButton color="neutral" variant="ghost" :disabled="verifying" @click="isOpen = false">关闭</UButton>
          <UButton v-if="canVerify || (detail?.status === 'pending' && detail?.challenges.length)" color="primary" icon="i-lucide-shield-check" :loading="verifying" :disabled="!canVerify" @click="verifyPending">
            验证并签发
          </UButton>
        </template>
        <template v-else>
          <UButton v-if="detail && challenges.length > 0" color="neutral" variant="ghost" :disabled="verifying" @click="isOpen = false">稍后验证</UButton>
          <UButton v-else color="neutral" variant="ghost" :disabled="submitting" @click="isOpen = false">取消</UButton>
          <UButton
            v-if="detail && challenges.length > 0"
            color="primary"
            icon="i-lucide-shield-check"
            :loading="verifying"
            @click="verifyPending"
          >
            验证并签发
          </UButton>
          <UButton
            v-else
            color="primary"
            :icon="kind === 'upload' ? 'i-lucide-upload' : 'i-lucide-shield-check'"
            :loading="submitting"
            :disabled="!canSubmit"
            @click="submit"
          >
            {{ kind === 'upload' ? '上传' : kind === 'dns-manual' ? '生成 DNS 记录' : '申请证书' }}
          </UButton>
        </template>
      </div>
    </template>
  </UModal>
</template>
