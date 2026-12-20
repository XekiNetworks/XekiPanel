<script setup lang="ts">
import { DNS_PROVIDER_LABELS, type Certificate, type CertificateStatus } from '@xekipanel/protocol';
import { computed, onMounted, ref } from 'vue';
import { api } from '@/api';
import CertificateModal from '@/components/CertificateModal.vue';
import { useNodesStore } from '@/stores/nodes';
import { formatDateTime } from '@/utils/format';

const nodesStore = useNodesStore();

const certificates = ref<Certificate[]>([]);
const loading = ref(false);
const loadError = ref('');
const pageError = ref('');

const modalOpen = ref(false);
const modalTarget = ref<Certificate | null>(null);
const renewingId = ref<string | null>(null);

const deployTarget = ref<Certificate | null>(null);
const deployNodeId = ref('');
const deploying = ref(false);
const deployError = ref('');
const deployOpen = computed({
  get: () => deployTarget.value !== null,
  set: (value: boolean) => {
    if (!value && !deploying.value) {
      deployTarget.value = null;
      deployError.value = '';
    }
  },
});

const deleteTarget = ref<Certificate | null>(null);
const deleting = ref(false);
const deleteError = ref('');
const deleteOpen = computed({
  get: () => deleteTarget.value !== null,
  set: (value: boolean) => {
    if (!value && !deleting.value) {
      deleteTarget.value = null;
      deleteError.value = '';
    }
  },
});

let seq = 0;

function errorText(error: unknown, fallback: string): string {
  return error instanceof Error ? error.message : fallback;
}

function methodLabel(cert: Certificate): string {
  if (cert.method === 'upload') return '上传';
  if (cert.method === 'http-01') return 'HTTP-01';
  if (cert.dnsProvider === 'manual') return 'DNS 手动';
  return cert.dnsProvider ? DNS_PROVIDER_LABELS[cert.dnsProvider] : 'DNS 自动';
}

function statusLabel(status: CertificateStatus): string {
  switch (status) {
    case 'valid':
      return '有效';
    case 'pending':
      return '待验证';
    case 'expired':
      return '已过期';
    default:
      return '异常';
  }
}

function statusColor(status: CertificateStatus): string {
  if (status === 'valid') return 'var(--app-accent)';
  if (status === 'pending') return 'var(--app-warn)';
  return 'var(--app-danger)';
}

function expiryDays(cert: Certificate): string {
  if (!cert.expiresAt) return '--';
  const days = Math.floor((cert.expiresAt - Date.now()) / 86400_000);
  if (days < 0) return `已过期 ${-days} 天`;
  return `剩余 ${days} 天`;
}

async function loadCertificates(silent = false) {
  const current = ++seq;
  if (!silent) loading.value = true;
  try {
    const result = await api.listCertificates();
    if (current !== seq) return;
    certificates.value = result.certificates;
    loadError.value = '';
  } catch (error) {
    if (current !== seq) return;
    loadError.value = errorText(error, '证书列表加载失败');
  } finally {
    if (current === seq) loading.value = false;
  }
}

function openCreate() {
  modalTarget.value = null;
  modalOpen.value = true;
}

function openDetail(cert: Certificate) {
  modalTarget.value = cert;
  modalOpen.value = true;
}

async function onModalDone() {
  await loadCertificates(true);
}

async function renew(cert: Certificate) {
  if (renewingId.value) return;
  pageError.value = '';
  renewingId.value = cert.id;
  try {
    const result = await api.renewCertificate(cert.id);
    await loadCertificates(true);
    if (result.certificate.status === 'pending') openDetail(result.certificate);
  } catch (error) {
    pageError.value = errorText(error, '证书续期失败');
    await loadCertificates(true);
  } finally {
    renewingId.value = null;
  }
}

function openDeploy(cert: Certificate) {
  deployNodeId.value = '';
  deployError.value = '';
  deployTarget.value = cert;
}

async function confirmDeploy() {
  const target = deployTarget.value;
  if (!target || !deployNodeId.value || deploying.value) return;
  deploying.value = true;
  deployError.value = '';
  try {
    await api.deployCertificate(target.id, deployNodeId.value);
    deployTarget.value = null;
    await loadCertificates(true);
  } catch (error) {
    deployError.value = errorText(error, '证书分发失败');
  } finally {
    deploying.value = false;
  }
}

function askDelete(cert: Certificate) {
  deleteError.value = '';
  deleteTarget.value = cert;
}

async function confirmDelete() {
  const target = deleteTarget.value;
  if (!target || deleting.value) return;
  deleting.value = true;
  deleteError.value = '';
  try {
    await api.deleteCertificate(target.id);
    deleteTarget.value = null;
    await loadCertificates(true);
  } catch (error) {
    deleteError.value = errorText(error, '删除证书失败');
  } finally {
    deleting.value = false;
  }
}

function certMenu(cert: Certificate) {
  const items: Array<Array<{ label: string; icon: string; onSelect: () => void }>> = [];
  const first: Array<{ label: string; icon: string; onSelect: () => void }> = [
    { label: cert.status === 'pending' ? '查看验证' : '详情', icon: 'i-lucide-eye', onSelect: () => openDetail(cert) },
  ];
  if (cert.method !== 'upload' && cert.status !== 'pending') {
    first.push({ label: '续期', icon: 'i-lucide-refresh-cw', onSelect: () => void renew(cert) });
  }
  if (cert.status === 'valid') {
    first.push({ label: '分发到节点', icon: 'i-lucide-send', onSelect: () => openDeploy(cert) });
  }
  items.push(first);
  items.push([{ label: '删除', icon: 'i-lucide-trash-2', onSelect: () => askDelete(cert) }]);
  return items;
}

onMounted(() => {
  void loadCertificates(false);
});
</script>

<template>
  <div class="mx-auto max-w-[1680px] px-4 py-5 sm:px-6">
    <div class="mb-4 flex flex-wrap items-center gap-2">
      <h1 class="page-title">SSL 证书</h1>
      <div class="ml-auto flex items-center gap-1.5">
        <UTooltip text="刷新">
          <UButton color="neutral" variant="outline" square icon="i-lucide-refresh-cw" :loading="loading" aria-label="刷新" @click="loadCertificates(false)" />
        </UTooltip>
        <UButton color="primary" icon="i-lucide-plus" @click="openCreate">申请证书</UButton>
      </div>
    </div>

    <p v-if="pageError" class="mb-3 flex items-start justify-between gap-3 rounded-[4px] border border-[var(--app-line)] bg-[var(--app-panel)] px-3 py-2 text-[12px] text-[var(--app-danger)]">
      <span class="break-words">{{ pageError }}</span>
      <button type="button" class="shrink-0 text-[var(--app-text-3)] hover:text-[var(--app-text)]" @click="pageError = ''">关闭</button>
    </p>

    <section class="panel overflow-hidden">
      <div class="flex h-11 items-center gap-2 border-b border-[var(--app-line)] px-3.5">
        <h2 class="section-title">证书</h2>
        <span class="font-mono text-[10.5px] text-[var(--app-text-3)]">{{ certificates.length }}</span>
      </div>

      <div v-if="loading && certificates.length === 0" class="flex items-center justify-center py-20 text-[12px] text-[var(--app-text-3)]">加载中</div>
      <div v-else-if="loadError && certificates.length === 0" class="flex flex-col items-center justify-center gap-3 py-20">
        <p class="max-w-[420px] text-center text-[12.5px] text-[var(--app-text-2)]">{{ loadError }}</p>
        <UButton color="neutral" variant="outline" @click="loadCertificates(false)">重试</UButton>
      </div>
      <div v-else-if="certificates.length === 0" class="flex flex-col items-center justify-center gap-3 py-20">
        <UIcon name="i-lucide-shield-check" class="size-6 text-[var(--app-text-3)]" />
        <p class="text-[13px] text-[var(--app-text-2)]">暂无证书</p>
        <UButton color="primary" icon="i-lucide-plus" @click="openCreate">申请证书</UButton>
      </div>
      <div v-else class="overflow-x-auto">
        <table class="data-table min-w-[920px]">
          <thead>
            <tr>
              <th>名称</th>
              <th>域名</th>
              <th>方式</th>
              <th>状态</th>
              <th>有效期</th>
              <th>续期</th>
              <th class="w-[64px] text-right">操作</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="cert in certificates" :key="cert.id" class="cursor-pointer" @click="openDetail(cert)">
              <td>
                <span class="text-[12.5px] font-medium text-[var(--app-text)]">{{ cert.name }}</span>
                <p v-if="cert.lastError" class="mt-0.5 max-w-[240px] truncate font-mono text-[10.5px] text-[var(--app-danger)]" :title="cert.lastError">
                  {{ cert.lastError }}
                </p>
              </td>
              <td class="max-w-[260px]">
                <div class="truncate font-mono text-[11.5px] text-[var(--app-text-2)]" :title="cert.domains.join(', ')">{{ cert.domains.join(', ') }}</div>
              </td>
              <td>
                <span class="chip">{{ methodLabel(cert) }}</span>
              </td>
              <td>
                <span class="inline-flex items-center gap-1.5 text-[11.5px]" :style="{ color: statusColor(cert.status) }">
                  <span class="size-1.5 rounded-full" :style="{ backgroundColor: statusColor(cert.status) }" />
                  {{ statusLabel(cert.status) }}
                </span>
              </td>
              <td>
                <div class="font-mono text-[11px] text-[var(--app-text-2)]">{{ cert.expiresAt ? formatDateTime(cert.expiresAt) : '--' }}</div>
                <div v-if="cert.status === 'valid' || cert.status === 'expired'" class="font-mono text-[10.5px] text-[var(--app-text-3)]">{{ expiryDays(cert) }}</div>
              </td>
              <td>
                <span class="font-mono text-[11px] text-[var(--app-text-2)]">{{ cert.autoRenew ? '自动' : '手动' }}</span>
              </td>
              <td @click.stop>
                <div class="flex justify-end">
                  <UDropdownMenu :items="certMenu(cert)" :ui="{ content: 'min-w-36' }">
                    <UButton
                      color="neutral"
                      variant="ghost"
                      square
                      size="xs"
                      icon="i-lucide-ellipsis-vertical"
                      :loading="renewingId === cert.id"
                      :aria-label="`证书操作 ${cert.name}`"
                    />
                  </UDropdownMenu>
                </div>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </section>

    <CertificateModal v-model:open="modalOpen" :target="modalTarget" @done="onModalDone" />

    <UModal
      v-model:open="deployOpen"
      :ui="{
        content: 'w-[92vw] max-w-[440px] p-0',
        header: 'p-0',
        body: 'p-0',
        footer: 'border-t border-[var(--app-line)] px-4 py-3',
      }"
    >
      <template #header="{ close }">
        <div class="flex w-full items-center justify-between border-b border-[var(--app-line)] py-3 pl-4 pr-2">
          <h2 class="text-[14px] font-semibold text-[var(--app-text)]">分发证书</h2>
          <UButton color="neutral" variant="ghost" square size="sm" icon="i-lucide-x" aria-label="关闭" :disabled="deploying" @click="close" />
        </div>
      </template>
      <template #body>
        <div class="space-y-3 px-4 py-4">
          <p class="break-words text-[12.5px] text-[var(--app-text-2)]">
            {{ deployTarget?.name }} · {{ deployTarget?.domains.join(', ') }}
          </p>
          <label class="block">
            <span class="field-label mb-1.5 block">目标节点</span>
            <select v-model="deployNodeId" class="field-input text-[12px]" :disabled="deploying">
              <option value="">{{ nodesStore.nodes.length === 0 ? '暂无节点' : '选择节点' }}</option>
              <option v-for="item in nodesStore.nodes" :key="item.id" :value="item.id">
                {{ item.name }} · {{ item.status === 'online' ? '在线' : '离线' }}
              </option>
            </select>
          </label>
          <p v-if="deployError" class="break-words rounded-[4px] border border-[var(--app-line)] bg-[var(--app-danger-soft)] px-3 py-2 font-mono text-[11px] text-[var(--app-danger)]">{{ deployError }}</p>
        </div>
      </template>
      <template #footer>
        <div class="flex w-full items-center justify-end gap-2">
          <UButton color="neutral" variant="ghost" :disabled="deploying" @click="deployOpen = false">取消</UButton>
          <UButton color="primary" icon="i-lucide-send" :loading="deploying" :disabled="!deployNodeId" @click="confirmDeploy">分发</UButton>
        </div>
      </template>
    </UModal>

    <UModal
      v-model:open="deleteOpen"
      :ui="{
        content: 'w-[92vw] max-w-[420px] p-0',
        header: 'p-0',
        body: 'p-0',
        footer: 'border-t border-[var(--app-line)] px-4 py-3',
      }"
    >
      <template #header="{ close }">
        <div class="flex w-full items-center justify-between border-b border-[var(--app-line)] py-3 pl-4 pr-2">
          <h2 class="text-[14px] font-semibold text-[var(--app-text)]">删除证书</h2>
          <UButton color="neutral" variant="ghost" square size="sm" icon="i-lucide-x" aria-label="关闭" :disabled="deleting" @click="close" />
        </div>
      </template>
      <template #body>
        <div class="space-y-2 px-4 py-4">
          <p class="break-words text-[12.5px] text-[var(--app-text-2)]">确定删除证书 {{ deleteTarget?.name }}？</p>
          <p v-if="deleteError" class="break-words rounded-[4px] border border-[var(--app-line)] bg-[var(--app-danger-soft)] px-3 py-2 font-mono text-[11px] text-[var(--app-danger)]">{{ deleteError }}</p>
        </div>
      </template>
      <template #footer>
        <div class="flex w-full items-center justify-end gap-2">
          <UButton color="neutral" variant="ghost" :disabled="deleting" @click="deleteOpen = false">取消</UButton>
          <UButton color="error" icon="i-lucide-trash-2" :loading="deleting" @click="confirmDelete">删除</UButton>
        </div>
      </template>
    </UModal>
  </div>
</template>
