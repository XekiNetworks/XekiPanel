<script setup lang="ts">
import type {
  FirewallRule,
  FirewallRuleInput,
  FirewallStatus,
  SshHardening,
  SshStatus,
} from '@xekipanel/protocol';
import { computed, onMounted, reactive, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { api } from '@/api';
import ToggleSwitch from '@/components/ToggleSwitch.vue';
import { useAuthStore } from '@/stores/auth';
import { useNodesStore } from '@/stores/nodes';

const route = useRoute();
const router = useRouter();
const auth = useAuthStore();
const nodesStore = useNodesStore();

const nodeId = computed(() => String(route.params.nodeId ?? ''));
const node = computed(() => nodesStore.nodeById(nodeId.value));
const canWrite = computed(() => auth.canWrite);

const fw = ref<FirewallStatus | null>(null);
const fwLoading = ref(false);
const fwError = ref('');
const fwActionError = ref('');
const fwNotice = ref('');

const ssh = ref<SshStatus | null>(null);
const sshLoading = ref(false);
const sshError = ref('');
const sshActionError = ref('');
const sshNotice = ref('');

let fwSeq = 0;
let sshSeq = 0;

const addRuleOpen = ref(false);
const addRuleSaving = ref(false);
const addRuleError = ref('');
const addRuleForm = reactive({
  action: 'allow' as FirewallRuleInput['action'],
  port: '',
  protocol: 'tcp' as FirewallRuleInput['protocol'],
  from: '',
});

const ruleToDelete = ref<FirewallRule | null>(null);
const deletingRule = ref(false);
const deleteRuleError = ref('');
const deleteRuleOpen = computed({
  get: () => ruleToDelete.value !== null,
  set: (value: boolean) => {
    if (!value && !deletingRule.value) ruleToDelete.value = null;
  },
});

const toggleConfirmOpen = ref(false);
const toggleTarget = ref(true);
const togglingFw = ref(false);
const toggleError = ref('');
const reloadingFw = ref(false);

const applyingSsh = ref(false);
const sshForm = reactive<SshHardening>({
  permitRootLogin: 'prohibit-password',
  passwordAuthentication: false,
  pubkeyAuthentication: true,
  permitEmptyPasswords: false,
  maxAuthTries: 4,
  loginGraceTime: 60,
  x11Forwarding: false,
});

function errorText(error: unknown, fallback: string): string {
  return error instanceof Error ? error.message : fallback;
}

function fillSshForm(settings: SshHardening) {
  sshForm.permitRootLogin = settings.permitRootLogin;
  sshForm.passwordAuthentication = settings.passwordAuthentication;
  sshForm.pubkeyAuthentication = settings.pubkeyAuthentication;
  sshForm.permitEmptyPasswords = settings.permitEmptyPasswords;
  sshForm.maxAuthTries = settings.maxAuthTries;
  sshForm.loginGraceTime = settings.loginGraceTime;
  sshForm.x11Forwarding = settings.x11Forwarding;
}

async function loadFirewall(silent = false) {
  const id = nodeId.value;
  if (!id) return;
  const seq = ++fwSeq;
  if (!silent) fwLoading.value = true;
  try {
    const result = await api.getFirewall(id);
    if (seq !== fwSeq) return;
    fw.value = result;
    fwError.value = '';
  } catch (error) {
    if (seq !== fwSeq) return;
    fwError.value = errorText(error, '防火墙状态加载失败');
  } finally {
    if (seq === fwSeq) fwLoading.value = false;
  }
}

async function loadSsh(silent = false) {
  const id = nodeId.value;
  if (!id) return;
  const seq = ++sshSeq;
  if (!silent) sshLoading.value = true;
  try {
    const result = await api.getSsh(id);
    if (seq !== sshSeq) return;
    ssh.value = result;
    sshError.value = '';
    if (result.settings) fillSshForm(result.settings);
  } catch (error) {
    if (seq !== sshSeq) return;
    sshError.value = errorText(error, 'SSH 状态加载失败');
  } finally {
    if (seq === sshSeq) sshLoading.value = false;
  }
}

function resetForNode() {
  fwSeq += 1;
  sshSeq += 1;
  fw.value = null;
  ssh.value = null;
  fwLoading.value = false;
  sshLoading.value = false;
  fwError.value = '';
  sshError.value = '';
  fwActionError.value = '';
  sshActionError.value = '';
  fwNotice.value = '';
  sshNotice.value = '';
  addRuleOpen.value = false;
  ruleToDelete.value = null;
  toggleConfirmOpen.value = false;
  applyingSsh.value = false;
  reloadingFw.value = false;
}

function openAddRule() {
  if (!fw.value || !fw.value.available) return;
  Object.assign(addRuleForm, { action: 'allow', port: '', protocol: 'tcp', from: '' });
  addRuleError.value = '';
  addRuleOpen.value = true;
}

async function saveRule() {
  if (addRuleSaving.value) return;
  addRuleError.value = '';
  const port = addRuleForm.port.trim();
  const from = addRuleForm.from.trim();
  if (!/^[0-9]{1,5}(:[0-9]{1,5})?$/.test(port)) {
    addRuleError.value = '端口格式无效，例如 80 或 8000:8100';
    return;
  }
  if (from && !/^[0-9a-fA-F.:/]+$/.test(from)) {
    addRuleError.value = '来源地址格式无效';
    return;
  }
  addRuleSaving.value = true;
  try {
    const result = await api.addFirewallRule(nodeId.value, {
      action: addRuleForm.action,
      port,
      protocol: addRuleForm.protocol,
      from,
    });
    fw.value = result;
    addRuleOpen.value = false;
    fwActionError.value = '';
    fwNotice.value = '规则已添加';
  } catch (error) {
    addRuleError.value = errorText(error, '添加规则失败');
  } finally {
    addRuleSaving.value = false;
  }
}

function askDeleteRule(rule: FirewallRule) {
  deleteRuleError.value = '';
  ruleToDelete.value = rule;
}

async function confirmDeleteRule() {
  const target = ruleToDelete.value;
  if (!target || deletingRule.value) return;
  deletingRule.value = true;
  deleteRuleError.value = '';
  try {
    const result = await api.deleteFirewallRule(nodeId.value, target.number);
    fw.value = result;
    ruleToDelete.value = null;
    fwActionError.value = '';
    fwNotice.value = '规则已删除';
  } catch (error) {
    deleteRuleError.value = errorText(error, '删除规则失败');
  } finally {
    deletingRule.value = false;
  }
}

function askToggleFirewall() {
  const current = fw.value;
  if (!current || !current.available) return;
  toggleTarget.value = !current.active;
  toggleError.value = '';
  toggleConfirmOpen.value = true;
}

async function confirmToggleFirewall() {
  if (togglingFw.value) return;
  togglingFw.value = true;
  toggleError.value = '';
  try {
    const result = await api.toggleFirewall(nodeId.value, toggleTarget.value);
    fw.value = result;
    toggleConfirmOpen.value = false;
    fwActionError.value = '';
    fwNotice.value = result.active ? '防火墙已启用' : '防火墙已停用';
  } catch (error) {
    toggleError.value = errorText(error, '切换防火墙状态失败');
  } finally {
    togglingFw.value = false;
  }
}

async function reloadFirewall() {
  if (reloadingFw.value) return;
  reloadingFw.value = true;
  fwActionError.value = '';
  fwNotice.value = '';
  try {
    fw.value = await api.reloadFirewall(nodeId.value);
    fwNotice.value = '防火墙规则已重载';
  } catch (error) {
    fwActionError.value = errorText(error, '重载防火墙失败');
  } finally {
    reloadingFw.value = false;
  }
}

async function applySsh() {
  if (applyingSsh.value) return;
  sshActionError.value = '';
  sshNotice.value = '';
  const maxAuthTries = Number(sshForm.maxAuthTries);
  const loginGraceTime = Number(sshForm.loginGraceTime);
  if (!Number.isInteger(maxAuthTries) || maxAuthTries < 1 || maxAuthTries > 10) {
    sshActionError.value = '最大认证尝试次数需为 1–10';
    return;
  }
  if (!Number.isInteger(loginGraceTime) || loginGraceTime < 10 || loginGraceTime > 600) {
    sshActionError.value = '登录宽限时间需为 10–600 秒';
    return;
  }
  applyingSsh.value = true;
  try {
    await api.applySsh(nodeId.value, { ...sshForm, maxAuthTries, loginGraceTime });
    await loadSsh(true);
    sshNotice.value = 'SSH 配置已应用';
  } catch (error) {
    sshActionError.value = errorText(error, '应用 SSH 配置失败');
  } finally {
    applyingSsh.value = false;
  }
}

watch(nodeId, () => {
  resetForNode();
  void loadFirewall(false);
  void loadSsh(false);
});

onMounted(() => {
  void loadFirewall(false);
  void loadSsh(false);
});
</script>

<template>
  <div class="mx-auto max-w-[1680px] px-4 py-5 sm:px-6">
    <div class="mb-4 flex flex-wrap items-center gap-2">
      <h1 class="page-title">防火墙与 SSH</h1>
      <span class="hidden items-center gap-1.5 sm:inline-flex">
        <span class="status-dot" :data-online="node?.status === 'online'" />
        <span class="font-mono text-[11px] text-[var(--app-text-3)]">{{ node?.name ?? '--' }}</span>
      </span>
    </div>

    <div v-if="nodesStore.loaded && !node" class="panel flex flex-col items-center justify-center gap-3 py-20">
      <UIcon name="i-lucide-server" class="size-6 text-[var(--app-text-3)]" />
      <p class="text-[13px] text-[var(--app-text-2)]">节点不存在</p>
      <UButton color="neutral" variant="outline" icon="i-lucide-arrow-left" @click="router.push({ name: 'dashboard' })">返回节点列表</UButton>
    </div>

    <div v-else class="grid grid-cols-1 items-start gap-4 xl:grid-cols-[minmax(0,1.15fr)_minmax(0,1fr)]">
      <!-- Firewall -->
      <section class="panel overflow-hidden">
        <div class="flex min-h-11 flex-wrap items-center gap-2 border-b border-[var(--app-line)] px-3.5 py-1.5">
          <h2 class="section-title">防火墙</h2>
          <template v-if="fw">
            <span class="chip">{{ fw.backend === 'none' ? '未安装' : fw.backend }}</span>
            <span
              v-if="fw.available"
              class="inline-flex items-center gap-1.5 text-[11.5px]"
              :style="{ color: fw.active ? 'var(--app-accent)' : 'var(--app-text-3)' }"
            >
              <span class="size-1.5 rounded-full" :style="{ backgroundColor: fw.active ? 'var(--app-accent)' : 'var(--app-text-3)' }" />
              {{ fw.active ? '已启用' : '已停用' }}
            </span>
          </template>
          <div class="ml-auto flex flex-wrap items-center gap-1.5">
            <UButton
              v-if="fw?.available"
              color="primary"
              variant="soft"
              size="xs"
              icon="i-lucide-plus"
              :disabled="!canWrite"
              @click="openAddRule"
            >
              添加规则
            </UButton>
            <UButton
              v-if="fw?.available"
              color="neutral"
              variant="outline"
              size="xs"
              :icon="fw.active ? 'i-lucide-power-off' : 'i-lucide-power'"
              :disabled="!canWrite"
              @click="askToggleFirewall"
            >
              {{ fw.active ? '停用' : '启用' }}
            </UButton>
            <UTooltip v-if="fw?.available" text="重载规则">
              <UButton
                color="neutral"
                variant="outline"
                square
                size="xs"
                icon="i-lucide-refresh-cw"
                :loading="reloadingFw"
                :disabled="!canWrite"
                aria-label="重载防火墙规则"
                @click="reloadFirewall"
              />
            </UTooltip>
            <UTooltip text="刷新">
              <UButton
                color="neutral"
                variant="outline"
                square
                size="xs"
                icon="i-lucide-rotate-cw"
                :loading="fwLoading"
                aria-label="刷新防火墙状态"
                @click="loadFirewall(false)"
              />
            </UTooltip>
          </div>
        </div>

        <p v-if="fwActionError" class="flex items-start justify-between gap-3 border-b border-[var(--app-line)] px-3.5 py-2 text-[12px] text-[var(--app-danger)]">
          <span class="break-words">{{ fwActionError }}</span>
          <button type="button" class="shrink-0 text-[var(--app-text-3)] hover:text-[var(--app-text)]" @click="fwActionError = ''">关闭</button>
        </p>
        <p v-if="fwNotice" class="flex items-start justify-between gap-3 border-b border-[var(--app-line)] px-3.5 py-2 text-[12px] text-[var(--app-accent)]">
          <span class="break-words">{{ fwNotice }}</span>
          <button type="button" class="shrink-0 text-[var(--app-text-3)] hover:text-[var(--app-text)]" @click="fwNotice = ''">关闭</button>
        </p>

        <div v-if="fwLoading && !fw" class="flex items-center justify-center py-20 text-[12px] text-[var(--app-text-3)]">加载中</div>
        <div v-else-if="fwError && !fw" class="flex flex-col items-center justify-center gap-3 py-20">
          <p class="max-w-[420px] text-center text-[12.5px] text-[var(--app-text-2)]">{{ fwError }}</p>
          <UButton color="neutral" variant="outline" @click="loadFirewall(false)">重试</UButton>
        </div>
        <div v-else-if="fw && fw.backend === 'none'" class="flex flex-col items-center justify-center gap-3 py-20">
          <UIcon name="i-lucide-shield-off" class="size-6 text-[var(--app-text-3)]" />
          <p class="text-[13px] text-[var(--app-text-2)]">节点未安装 ufw 或 firewalld</p>
          <UButton color="neutral" variant="outline" @click="loadFirewall(false)">重试</UButton>
        </div>
        <template v-else-if="fw">
          <div class="flex flex-wrap items-center gap-x-5 gap-y-1 border-b border-[var(--app-line)] px-3.5 py-2 text-[11.5px] text-[var(--app-text-3)]">
            <span>默认入站 <span class="mono-value text-[var(--app-text-2)]">{{ fw.defaultIncoming || '--' }}</span></span>
            <span>规则 <span class="mono-value text-[var(--app-text-2)]">{{ fw.rules.length }}</span></span>
          </div>
          <div v-if="fw.rules.length === 0" class="flex flex-col items-center justify-center gap-3 py-16">
            <UIcon name="i-lucide-shield" class="size-6 text-[var(--app-text-3)]" />
            <p class="text-[13px] text-[var(--app-text-2)]">暂无规则</p>
            <UButton v-if="canWrite" color="primary" icon="i-lucide-plus" @click="openAddRule">添加规则</UButton>
          </div>
          <div v-else class="overflow-x-auto">
            <table class="data-table min-w-[560px]">
              <thead>
                <tr>
                  <th class="w-[54px]">编号</th>
                  <th class="w-[72px]">动作</th>
                  <th>端口</th>
                  <th class="w-[72px]">协议</th>
                  <th>来源</th>
                  <th class="w-[52px] text-right">操作</th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="rule in fw.rules" :key="rule.number" :title="rule.raw">
                  <td class="font-mono text-[11px] text-[var(--app-text-3)]">{{ rule.number }}</td>
                  <td>
                    <span class="inline-flex items-center gap-1.5 whitespace-nowrap text-[11.5px]" :style="{ color: rule.action === 'allow' ? 'var(--app-accent)' : 'var(--app-danger)' }">
                      <span class="size-1.5 rounded-full" :style="{ backgroundColor: rule.action === 'allow' ? 'var(--app-accent)' : 'var(--app-danger)' }" />
                      {{ rule.action === 'allow' ? '允许' : '拒绝' }}
                    </span>
                  </td>
                  <td class="font-mono text-[11.5px] text-[var(--app-text)]">{{ rule.port || '--' }}</td>
                  <td class="font-mono text-[11px] uppercase text-[var(--app-text-2)]">{{ rule.protocol || 'any' }}</td>
                  <td class="max-w-[180px] truncate font-mono text-[11px] text-[var(--app-text-2)]" :title="rule.from">{{ rule.from || '--' }}</td>
                  <td>
                    <div class="flex justify-end">
                      <UButton
                        color="neutral"
                        variant="ghost"
                        square
                        size="xs"
                        icon="i-lucide-trash-2"
                        :disabled="!canWrite"
                        :aria-label="`删除规则 ${rule.number}`"
                        @click="askDeleteRule(rule)"
                      />
                    </div>
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
        </template>
      </section>

      <!-- SSH -->
      <section class="panel overflow-hidden">
        <div class="flex min-h-11 flex-wrap items-center gap-2 border-b border-[var(--app-line)] px-3.5 py-1.5">
          <h2 class="section-title">SSH 加固</h2>
          <template v-if="ssh">
            <span v-if="!ssh.available" class="chip">不可用</span>
            <span
              v-else
              class="inline-flex items-center gap-1.5 text-[11.5px]"
              :style="{ color: ssh.applied ? 'var(--app-accent)' : 'var(--app-text-3)' }"
            >
              <span class="size-1.5 rounded-full" :style="{ backgroundColor: ssh.applied ? 'var(--app-accent)' : 'var(--app-text-3)' }" />
              {{ ssh.applied ? '已加固' : '默认配置' }}
            </span>
            <span class="hidden min-w-0 flex-1 truncate text-right font-mono text-[10.5px] text-[var(--app-text-3)] sm:inline" :title="ssh.configPath">{{ ssh.configPath }}</span>
          </template>
          <div class="ml-auto flex items-center gap-1.5 sm:ml-0">
            <UTooltip text="刷新">
              <UButton
                color="neutral"
                variant="outline"
                square
                size="xs"
                icon="i-lucide-rotate-cw"
                :loading="sshLoading"
                aria-label="刷新 SSH 状态"
                @click="loadSsh(false)"
              />
            </UTooltip>
          </div>
        </div>

        <p v-if="sshActionError" class="flex items-start justify-between gap-3 border-b border-[var(--app-line)] px-3.5 py-2 text-[12px] text-[var(--app-danger)]">
          <span class="break-words">{{ sshActionError }}</span>
          <button type="button" class="shrink-0 text-[var(--app-text-3)] hover:text-[var(--app-text)]" @click="sshActionError = ''">关闭</button>
        </p>
        <p v-if="sshNotice" class="flex items-start justify-between gap-3 border-b border-[var(--app-line)] px-3.5 py-2 text-[12px] text-[var(--app-accent)]">
          <span class="break-words">{{ sshNotice }}</span>
          <button type="button" class="shrink-0 text-[var(--app-text-3)] hover:text-[var(--app-text)]" @click="sshNotice = ''">关闭</button>
        </p>

        <div v-if="sshLoading && !ssh" class="flex items-center justify-center py-20 text-[12px] text-[var(--app-text-3)]">加载中</div>
        <div v-else-if="sshError && !ssh" class="flex flex-col items-center justify-center gap-3 py-20">
          <p class="max-w-[380px] text-center text-[12.5px] text-[var(--app-text-2)]">{{ sshError }}</p>
          <UButton color="neutral" variant="outline" @click="loadSsh(false)">重试</UButton>
        </div>
        <div v-else-if="ssh && (!ssh.available || !ssh.settings)" class="flex flex-col items-center justify-center gap-3 px-4 py-20">
          <UIcon name="i-lucide-shield-off" class="size-6 text-[var(--app-text-3)]" />
          <p class="max-w-[380px] break-words text-center text-[13px] text-[var(--app-text-2)]">{{ ssh.output || '未找到 sshd 或配置文件' }}</p>
          <UButton color="neutral" variant="outline" @click="loadSsh(false)">重试</UButton>
        </div>
        <template v-else-if="ssh?.settings">
          <div class="grid grid-cols-1 gap-3 px-3.5 py-3.5 sm:grid-cols-3">
            <label class="block">
              <span class="field-label mb-1.5 block">root 登录</span>
              <select v-model="sshForm.permitRootLogin" class="field-input text-[12px]" :disabled="!canWrite || applyingSsh">
                <option value="prohibit-password">仅密钥</option>
                <option value="no">禁止</option>
                <option value="yes">允许</option>
                <option value="forced-commands-only">仅强制命令</option>
              </select>
            </label>
            <label class="block">
              <span class="field-label mb-1.5 block">最大认证尝试</span>
              <input v-model.number="sshForm.maxAuthTries" class="field-input font-mono" type="number" min="1" max="10" step="1" :disabled="!canWrite || applyingSsh" />
            </label>
            <label class="block">
              <span class="field-label mb-1.5 block">登录宽限 (秒)</span>
              <input v-model.number="sshForm.loginGraceTime" class="field-input font-mono" type="number" min="10" max="600" step="1" :disabled="!canWrite || applyingSsh" />
            </label>
          </div>
          <div class="border-t border-[var(--app-line)] px-3.5">
            <div class="flex items-center justify-between gap-3 border-b border-[var(--app-line)] py-2.5">
              <span class="text-[12.5px] text-[var(--app-text-2)]">密码登录</span>
              <ToggleSwitch v-model="sshForm.passwordAuthentication" :disabled="!canWrite || applyingSsh" label="密码登录" />
            </div>
            <div class="flex items-center justify-between gap-3 border-b border-[var(--app-line)] py-2.5">
              <span class="text-[12.5px] text-[var(--app-text-2)]">公钥登录</span>
              <ToggleSwitch v-model="sshForm.pubkeyAuthentication" :disabled="!canWrite || applyingSsh" label="公钥登录" />
            </div>
            <div class="flex items-center justify-between gap-3 border-b border-[var(--app-line)] py-2.5">
              <span class="text-[12.5px] text-[var(--app-text-2)]">允许空密码</span>
              <ToggleSwitch v-model="sshForm.permitEmptyPasswords" :disabled="!canWrite || applyingSsh" label="允许空密码" />
            </div>
            <div class="flex items-center justify-between gap-3 py-2.5">
              <span class="text-[12.5px] text-[var(--app-text-2)]">X11 转发</span>
              <ToggleSwitch v-model="sshForm.x11Forwarding" :disabled="!canWrite || applyingSsh" label="X11 转发" />
            </div>
          </div>
          <div class="flex flex-wrap items-center gap-2 border-t border-[var(--app-line)] px-3.5 py-3">
            <p class="min-w-0 flex-1 text-[11.5px] text-[var(--app-warn)]">应用后将重载 sshd，请确认已保留可用的登录方式</p>
            <UButton
              color="primary"
              icon="i-lucide-shield-check"
              :loading="applyingSsh"
              :disabled="!canWrite"
              @click="applySsh"
            >
              应用配置
            </UButton>
          </div>
        </template>
      </section>
    </div>

    <!-- Add firewall rule -->
    <UModal
      v-model:open="addRuleOpen"
      :ui="{
        content: 'w-[92vw] max-w-[440px] overflow-hidden p-0',
        header: 'p-0',
        body: 'p-0',
        footer: 'border-t border-[var(--app-line)] px-4 py-3',
      }"
    >
      <template #header="{ close }">
        <div class="flex w-full items-center justify-between border-b border-[var(--app-line)] py-3 pl-4 pr-2">
          <h2 class="text-[14px] font-semibold text-[var(--app-text)]">添加防火墙规则</h2>
          <UButton color="neutral" variant="ghost" square size="sm" icon="i-lucide-x" aria-label="关闭" :disabled="addRuleSaving" @click="close" />
        </div>
      </template>
      <template #body>
        <div class="space-y-3.5 px-4 py-4">
          <div class="grid grid-cols-3 gap-3">
            <label class="block">
              <span class="field-label mb-1.5 block">动作</span>
              <select v-model="addRuleForm.action" class="field-input text-[12px]" :disabled="addRuleSaving">
                <option value="allow">允许</option>
                <option value="deny">拒绝</option>
              </select>
            </label>
            <label class="block">
              <span class="field-label mb-1.5 block">端口</span>
              <input v-model="addRuleForm.port" class="field-input font-mono" type="text" placeholder="80 或 8000:8100" :disabled="addRuleSaving" />
            </label>
            <label class="block">
              <span class="field-label mb-1.5 block">协议</span>
              <select v-model="addRuleForm.protocol" class="field-input text-[12px]" :disabled="addRuleSaving">
                <option value="tcp">TCP</option>
                <option value="udp">UDP</option>
              </select>
            </label>
          </div>
          <label class="block">
            <span class="field-label mb-1.5 block">来源地址</span>
            <input v-model="addRuleForm.from" class="field-input font-mono text-[12px]" type="text" placeholder="留空表示任意地址" :disabled="addRuleSaving" />
          </label>
          <p v-if="addRuleError" class="break-words rounded-[4px] border border-[var(--app-line)] bg-[var(--app-danger-soft)] px-3 py-2 font-mono text-[11px] text-[var(--app-danger)]">{{ addRuleError }}</p>
        </div>
      </template>
      <template #footer>
        <div class="flex w-full items-center justify-end gap-2">
          <UButton color="neutral" variant="ghost" :disabled="addRuleSaving" @click="addRuleOpen = false">取消</UButton>
          <UButton color="primary" icon="i-lucide-check" :loading="addRuleSaving" @click="saveRule">添加</UButton>
        </div>
      </template>
    </UModal>

    <!-- Delete rule -->
    <UModal
      v-model:open="deleteRuleOpen"
      :ui="{
        content: 'w-[92vw] max-w-[420px] overflow-hidden p-0',
        header: 'p-0',
        body: 'p-0',
        footer: 'border-t border-[var(--app-line)] px-4 py-3',
      }"
    >
      <template #header="{ close }">
        <div class="flex w-full items-center justify-between border-b border-[var(--app-line)] py-3 pl-4 pr-2">
          <h2 class="text-[14px] font-semibold text-[var(--app-text)]">删除防火墙规则</h2>
          <UButton color="neutral" variant="ghost" square size="sm" icon="i-lucide-x" aria-label="关闭" :disabled="deletingRule" @click="close" />
        </div>
      </template>
      <template #body>
        <div class="space-y-2 px-4 py-4">
          <p class="break-words text-[12.5px] text-[var(--app-text-2)]">
            确定删除规则 #{{ ruleToDelete?.number }}（{{ ruleToDelete?.action === 'allow' ? '允许' : '拒绝' }} {{ ruleToDelete?.port }}/{{ ruleToDelete?.protocol }}）？
          </p>
          <p v-if="deleteRuleError" class="break-words rounded-[4px] border border-[var(--app-line)] bg-[var(--app-danger-soft)] px-3 py-2 font-mono text-[11px] text-[var(--app-danger)]">{{ deleteRuleError }}</p>
        </div>
      </template>
      <template #footer>
        <div class="flex w-full items-center justify-end gap-2">
          <UButton color="neutral" variant="ghost" :disabled="deletingRule" @click="deleteRuleOpen = false">取消</UButton>
          <UButton color="error" icon="i-lucide-trash-2" :loading="deletingRule" @click="confirmDeleteRule">删除</UButton>
        </div>
      </template>
    </UModal>

    <!-- Toggle firewall -->
    <UModal
      v-model:open="toggleConfirmOpen"
      :ui="{
        content: 'w-[92vw] max-w-[420px] overflow-hidden p-0',
        header: 'p-0',
        body: 'p-0',
        footer: 'border-t border-[var(--app-line)] px-4 py-3',
      }"
    >
      <template #header="{ close }">
        <div class="flex w-full items-center justify-between border-b border-[var(--app-line)] py-3 pl-4 pr-2">
          <h2 class="text-[14px] font-semibold text-[var(--app-text)]">{{ toggleTarget ? '启用防火墙' : '停用防火墙' }}</h2>
          <UButton color="neutral" variant="ghost" square size="sm" icon="i-lucide-x" aria-label="关闭" :disabled="togglingFw" @click="close" />
        </div>
      </template>
      <template #body>
        <div class="space-y-2 px-4 py-4">
          <p class="text-[12.5px] text-[var(--app-text-2)]">
            {{ toggleTarget ? '启用后未放行的入站端口将被拦截，请确认已放行 SSH 端口。' : '停用后防火墙将不再过滤流量。' }}
          </p>
          <p v-if="toggleError" class="break-words rounded-[4px] border border-[var(--app-line)] bg-[var(--app-danger-soft)] px-3 py-2 font-mono text-[11px] text-[var(--app-danger)]">{{ toggleError }}</p>
        </div>
      </template>
      <template #footer>
        <div class="flex w-full items-center justify-end gap-2">
          <UButton color="neutral" variant="ghost" :disabled="togglingFw" @click="toggleConfirmOpen = false">取消</UButton>
          <UButton :color="toggleTarget ? 'primary' : 'error'" :icon="toggleTarget ? 'i-lucide-power' : 'i-lucide-power-off'" :loading="togglingFw" @click="confirmToggleFirewall">
            {{ toggleTarget ? '启用' : '停用' }}
          </UButton>
        </div>
      </template>
    </UModal>
  </div>
</template>
