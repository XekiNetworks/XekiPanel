<script setup lang="ts">
import {
  ALERT_OPERATOR_LABELS,
  AlertMetricLabels,
  type AlertChannel,
  type AlertChannelInput,
  type AlertChannelType,
  type AlertEvent,
  type AlertMetric,
  type AlertOperator,
  type AlertRule,
  type AlertRuleInput,
  type AlertSeverity,
  type AlertSilence,
  type AlertSilenceInput,
  type AlertStatus,
} from '@xekipanel/protocol';
import { useIntervalFn } from '@vueuse/core';
import { computed, onMounted, reactive, ref } from 'vue';
import { api } from '@/api';
import ToggleSwitch from '@/components/ToggleSwitch.vue';
import { useAuthStore } from '@/stores/auth';
import { useNodesStore } from '@/stores/nodes';
import { formatDateTime } from '@/utils/format';

type Tab = 'rules' | 'events' | 'channels' | 'silences';
type DeleteKind = 'rule' | 'channel' | 'silence' | 'event';

const EVENT_LIMIT = 50;

const metricOptions = Object.entries(AlertMetricLabels).map(([value, label]) => ({
  value: value as AlertMetric,
  label,
}));
const operatorOptions: Array<{ value: AlertOperator; label: string }> = [
  { value: 'gt', label: '大于 (>)' },
  { value: 'gte', label: '大于等于 (≥)' },
  { value: 'lt', label: '小于 (<)' },
  { value: 'lte', label: '小于等于 (≤)' },
];
const severityOptions: Array<{ value: AlertSeverity; label: string }> = [
  { value: 'info', label: '信息' },
  { value: 'warning', label: '警告' },
  { value: 'critical', label: '严重' },
];
const channelTypeOptions: Array<{ value: AlertChannelType; label: string }> = [
  { value: 'webhook', label: 'Webhook' },
  { value: 'dingtalk', label: '钉钉' },
  { value: 'feishu', label: '飞书' },
  { value: 'wecom', label: '企业微信' },
  { value: 'email', label: '邮件' },
];
const severityLabels: Record<AlertSeverity, string> = { info: '信息', warning: '警告', critical: '严重' };
const channelTypeLabels: Record<AlertChannelType, string> = {
  webhook: 'Webhook',
  dingtalk: '钉钉',
  feishu: '飞书',
  wecom: '企业微信',
  email: '邮件',
};

const auth = useAuthStore();
const nodesStore = useNodesStore();

const tab = ref<Tab>('rules');
const status = ref<AlertStatus | null>(null);
const rules = ref<AlertRule[]>([]);
const channels = ref<AlertChannel[]>([]);
const events = ref<AlertEvent[]>([]);
const eventTotal = ref(0);
const silences = ref<AlertSilence[]>([]);
const eventStatusFilter = ref<'' | 'firing' | 'resolved'>('');

const loading = ref(false);
const loadError = ref('');
const pageError = ref('');
const notice = ref('');
const loadingMore = ref(false);
const testingChannelId = ref<string | null>(null);
const togglingRuleId = ref<string | null>(null);

const canWrite = computed(() => auth.canWrite);
const isAdmin = computed(() => auth.isAdmin);

const ruleModalOpen = ref(false);
const editingRule = ref<AlertRule | null>(null);
const ruleSaving = ref(false);
const ruleError = ref('');
const ruleForm = reactive({
  name: '',
  metric: 'cpuPercent' as AlertMetric,
  operator: 'gt' as AlertOperator,
  threshold: 80,
  forSeconds: 0,
  severity: 'warning' as AlertSeverity,
  nodeIds: [] as string[],
  channelIds: [] as string[],
  enabled: true,
});

const channelModalOpen = ref(false);
const editingChannel = ref<AlertChannel | null>(null);
const channelSaving = ref(false);
const channelError = ref('');
const channelForm = reactive({
  name: '',
  type: 'webhook' as AlertChannelType,
  enabled: true,
  url: '',
  secret: '',
  host: '',
  port: 587,
  secure: false,
  username: '',
  password: '',
  from: '',
  to: '',
});

const silenceModalOpen = ref(false);
const silenceSaving = ref(false);
const silenceError = ref('');
const silenceForm = reactive({
  name: '',
  startsAt: '',
  endsAt: '',
  ruleId: '',
  nodeId: '',
  metric: '',
});

const deleteTarget = ref<{ kind: DeleteKind; id: string; name: string } | null>(null);
const deleting = ref(false);
const deleteError = ref('');
const deleteOpen = computed({
  get: () => deleteTarget.value !== null,
  set: (value: boolean) => {
    if (!value && !deleting.value) deleteTarget.value = null;
  },
});

const deleteLabel = computed(() => {
  switch (deleteTarget.value?.kind) {
    case 'rule':
      return '删除告警规则';
    case 'channel':
      return '删除通知渠道';
    case 'silence':
      return '删除静默窗口';
    case 'event':
      return '删除告警事件';
    default:
      return '删除';
  }
});

function errorText(error: unknown, fallback: string): string {
  return error instanceof Error ? error.message : fallback;
}

function severityColor(severity: AlertSeverity): string {
  if (severity === 'critical') return 'var(--app-danger)';
  if (severity === 'warning') return 'var(--app-warn)';
  return 'var(--app-text-2)';
}

function nodeName(id: string): string {
  return nodesStore.nodeById(id)?.name ?? id.slice(0, 8);
}

function ruleScope(rule: AlertRule): string {
  if (rule.nodeIds.length === 0) return '全部节点';
  if (rule.nodeIds.length === 1) return nodeName(rule.nodeIds[0]!);
  return `${rule.nodeIds.length} 个节点`;
}

function ruleChannelLabel(rule: AlertRule): string {
  if (rule.channelIds.length === 0) return '不通知';
  const names = rule.channelIds
    .map((id) => channels.value.find((channel) => channel.id === id)?.name)
    .filter((name): name is string => Boolean(name));
  if (names.length === 0) return `${rule.channelIds.length} 个渠道`;
  if (names.length <= 2) return names.join('、');
  return `${names.slice(0, 2).join('、')} 等 ${names.length} 个`;
}

function channelTarget(channel: AlertChannel): string {
  const config = channel.config;
  if (channel.type === 'email') {
    const to = Array.isArray(config.to) ? config.to.join(', ') : String(config.to ?? '');
    return `${String(config.host ?? '')} · ${to}`;
  }
  return String(config.url ?? '');
}

function ruleInput(rule: AlertRule, enabled = rule.enabled): AlertRuleInput {
  return {
    name: rule.name,
    metric: rule.metric,
    operator: rule.operator,
    threshold: rule.threshold,
    forSeconds: rule.forSeconds,
    severity: rule.severity,
    nodeIds: [...rule.nodeIds],
    channelIds: [...rule.channelIds],
    enabled,
  };
}

function eventNotify(event: AlertEvent): { label: string; color: string } {
  if (event.notifiedAt === null) return { label: '未通知', color: 'var(--app-text-3)' };
  if (event.notifyError) return { label: '发送失败', color: 'var(--app-danger)' };
  return { label: '已发送', color: 'var(--app-accent)' };
}

function eventCondition(event: AlertEvent): string {
  const display = Number.isInteger(event.value) ? String(event.value) : event.value.toFixed(2);
  return `${AlertMetricLabels[event.metric]} = ${display} (${ALERT_OPERATOR_LABELS[event.operator]} ${event.threshold})`;
}

function silenceState(silence: AlertSilence): { label: string; color: string } {
  const now = Date.now();
  if (now < silence.startsAt) return { label: '未开始', color: 'var(--app-text-3)' };
  if (now >= silence.endsAt) return { label: '已结束', color: 'var(--app-text-3)' };
  return { label: '生效中', color: 'var(--app-accent)' };
}

function silenceScope(silence: AlertSilence): string {
  const rule = silence.ruleId ? rules.value.find((item) => item.id === silence.ruleId)?.name : null;
  const node = silence.nodeId ? nodeName(silence.nodeId) : null;
  const metric = silence.metric ? AlertMetricLabels[silence.metric] : null;
  return [rule ?? '全部规则', node ?? '全部节点', metric ?? '全部指标'].join(' · ');
}

function toLocalInput(ms: number): string {
  const date = new Date(ms);
  const local = new Date(ms - date.getTimezoneOffset() * 60_000);
  return local.toISOString().slice(0, 16);
}

async function loadAll(silent = false) {
  if (!silent) loading.value = true;
  try {
    const [nextStatus, ruleResult, eventResult, silenceResult] = await Promise.all([
      api.getAlertStatus(),
      api.listAlertRules(),
      api.listAlertEvents({ limit: EVENT_LIMIT, offset: 0, status: eventStatusFilter.value || undefined }),
      api.listAlertSilences(),
    ]);
    status.value = nextStatus;
    rules.value = ruleResult.rules;
    events.value = eventResult.events;
    eventTotal.value = eventResult.total;
    silences.value = silenceResult.silences;
    if (isAdmin.value) {
      channels.value = (await api.listAlertChannels()).channels;
    } else {
      channels.value = [];
      if (tab.value === 'channels') tab.value = 'rules';
    }
    loadError.value = '';
  } catch (error) {
    if (!silent) loadError.value = errorText(error, '告警数据加载失败');
  } finally {
    if (!silent) loading.value = false;
  }
}

async function refreshEvents() {
  pageError.value = '';
  try {
    const result = await api.listAlertEvents({
      limit: EVENT_LIMIT,
      offset: 0,
      status: eventStatusFilter.value || undefined,
    });
    events.value = result.events;
    eventTotal.value = result.total;
  } catch (error) {
    pageError.value = errorText(error, '告警事件加载失败');
  }
}

async function loadMoreEvents() {
  if (loadingMore.value || events.value.length >= eventTotal.value) return;
  loadingMore.value = true;
  pageError.value = '';
  try {
    const result = await api.listAlertEvents({
      limit: EVENT_LIMIT,
      offset: events.value.length,
      status: eventStatusFilter.value || undefined,
    });
    const known = new Set(events.value.map((item) => item.id));
    events.value = [...events.value, ...result.events.filter((item) => !known.has(item.id))];
    eventTotal.value = result.total;
  } catch (error) {
    pageError.value = errorText(error, '告警事件加载失败');
  } finally {
    loadingMore.value = false;
  }
}

function setEventFilter(value: '' | 'firing' | 'resolved') {
  if (eventStatusFilter.value === value) return;
  eventStatusFilter.value = value;
  void refreshEvents();
}

async function refreshLive() {
  if (document.visibilityState !== 'visible') return;
  try {
    const [nextStatus, eventResult] = await Promise.all([
      api.getAlertStatus(),
      api.listAlertEvents({ limit: EVENT_LIMIT, offset: 0, status: eventStatusFilter.value || undefined }),
    ]);
    status.value = nextStatus;
    if (events.value.length <= EVENT_LIMIT) {
      events.value = eventResult.events;
      eventTotal.value = eventResult.total;
    }
  } catch {
    // Background polling stays quiet; explicit refresh surfaces errors.
  }
}

function openRuleCreate() {
  editingRule.value = null;
  Object.assign(ruleForm, {
    name: '',
    metric: 'cpuPercent',
    operator: 'gt',
    threshold: 80,
    forSeconds: 0,
    severity: 'warning',
    nodeIds: [],
    channelIds: [],
    enabled: true,
  });
  ruleError.value = '';
  ruleModalOpen.value = true;
}

function openRuleEdit(rule: AlertRule) {
  editingRule.value = rule;
  Object.assign(ruleForm, {
    name: rule.name,
    metric: rule.metric,
    operator: rule.operator,
    threshold: rule.threshold,
    forSeconds: rule.forSeconds,
    severity: rule.severity,
    nodeIds: [...rule.nodeIds],
    channelIds: [...rule.channelIds],
    enabled: rule.enabled,
  });
  ruleError.value = '';
  ruleModalOpen.value = true;
}

function toggleRuleNode(id: string) {
  const index = ruleForm.nodeIds.indexOf(id);
  if (index >= 0) ruleForm.nodeIds.splice(index, 1);
  else ruleForm.nodeIds.push(id);
}

function toggleRuleChannel(id: string) {
  const index = ruleForm.channelIds.indexOf(id);
  if (index >= 0) ruleForm.channelIds.splice(index, 1);
  else ruleForm.channelIds.push(id);
}

async function saveRule() {
  if (ruleSaving.value) return;
  ruleError.value = '';
  const name = ruleForm.name.trim();
  const threshold = Number(ruleForm.threshold);
  const forSeconds = Number(ruleForm.forSeconds);
  if (!name) {
    ruleError.value = '请填写规则名称';
    return;
  }
  if (!Number.isFinite(threshold)) {
    ruleError.value = '阈值必须是数字';
    return;
  }
  if (!Number.isInteger(forSeconds) || forSeconds < 0 || forSeconds > 3600) {
    ruleError.value = '持续时间需为 0–3600 的整数秒';
    return;
  }
  const input: AlertRuleInput = {
    name,
    metric: ruleForm.metric,
    operator: ruleForm.operator,
    threshold,
    forSeconds,
    severity: ruleForm.severity,
    nodeIds: [...ruleForm.nodeIds],
    channelIds: [...ruleForm.channelIds],
    enabled: ruleForm.enabled,
  };
  ruleSaving.value = true;
  try {
    if (editingRule.value) await api.updateAlertRule(editingRule.value.id, input);
    else await api.createAlertRule(input);
    ruleModalOpen.value = false;
    notice.value = editingRule.value ? '规则已更新' : '规则已创建';
    await loadAll(true);
  } catch (error) {
    ruleError.value = errorText(error, '保存规则失败');
  } finally {
    ruleSaving.value = false;
  }
}

async function toggleRule(rule: AlertRule) {
  if (!canWrite.value || togglingRuleId.value) return;
  pageError.value = '';
  togglingRuleId.value = rule.id;
  try {
    const result = await api.updateAlertRule(rule.id, ruleInput(rule, !rule.enabled));
    const index = rules.value.findIndex((item) => item.id === rule.id);
    if (index >= 0) rules.value[index] = result.rule;
  } catch (error) {
    pageError.value = errorText(error, '更新规则状态失败');
  } finally {
    togglingRuleId.value = null;
  }
}

function openChannelCreate() {
  editingChannel.value = null;
  Object.assign(channelForm, {
    name: '',
    type: 'webhook',
    enabled: true,
    url: '',
    secret: '',
    host: '',
    port: 587,
    secure: false,
    username: '',
    password: '',
    from: '',
    to: '',
  });
  channelError.value = '';
  channelModalOpen.value = true;
}

function openChannelEdit(channel: AlertChannel) {
  editingChannel.value = channel;
  const config = channel.config;
  Object.assign(channelForm, {
    name: channel.name,
    type: channel.type,
    enabled: channel.enabled,
    url: String(config.url ?? ''),
    secret: String(config.secret ?? ''),
    host: String(config.host ?? ''),
    port: Number(config.port ?? 587),
    secure: config.secure === true,
    username: String(config.username ?? ''),
    password: '',
    from: String(config.from ?? ''),
    to: Array.isArray(config.to) ? config.to.join(', ') : String(config.to ?? ''),
  });
  channelError.value = '';
  channelModalOpen.value = true;
}

async function saveChannel() {
  if (channelSaving.value) return;
  channelError.value = '';
  const name = channelForm.name.trim();
  if (!name) {
    channelError.value = '请填写渠道名称';
    return;
  }
  let config: Record<string, unknown>;
  if (channelForm.type === 'webhook') {
    config = { url: channelForm.url.trim(), secret: channelForm.secret.trim() };
  } else if (channelForm.type === 'email') {
    const recipients = channelForm.to.split(/[\s,;]+/).map((item) => item.trim()).filter(Boolean);
    const port = Number(channelForm.port);
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      channelError.value = 'SMTP 端口无效';
      return;
    }
    config = {
      host: channelForm.host.trim(),
      port,
      secure: channelForm.secure,
      username: channelForm.username.trim(),
      from: channelForm.from.trim(),
      to: recipients,
    };
    if (channelForm.password) config.password = channelForm.password;
  } else {
    config = { url: channelForm.url.trim() };
  }
  const input: AlertChannelInput = {
    name,
    type: channelForm.type,
    config,
    enabled: channelForm.enabled,
  };
  channelSaving.value = true;
  try {
    if (editingChannel.value) await api.updateAlertChannel(editingChannel.value.id, input);
    else await api.createAlertChannel(input);
    channelModalOpen.value = false;
    notice.value = editingChannel.value ? '通知渠道已更新' : '通知渠道已创建';
    await loadAll(true);
  } catch (error) {
    channelError.value = errorText(error, '保存通知渠道失败');
  } finally {
    channelSaving.value = false;
  }
}

async function testChannel(channel: AlertChannel) {
  if (testingChannelId.value) return;
  pageError.value = '';
  notice.value = '';
  testingChannelId.value = channel.id;
  try {
    const result = await api.testAlertChannel(channel.id);
    notice.value = `${channel.name}: ${result.output}`;
  } catch (error) {
    pageError.value = errorText(error, '发送测试通知失败');
  } finally {
    testingChannelId.value = null;
  }
}

function openSilenceCreate() {
  const now = Date.now();
  Object.assign(silenceForm, {
    name: '',
    startsAt: toLocalInput(now),
    endsAt: toLocalInput(now + 60 * 60_000),
    ruleId: '',
    nodeId: '',
    metric: '',
  });
  silenceError.value = '';
  silenceModalOpen.value = true;
}

async function saveSilence() {
  if (silenceSaving.value) return;
  silenceError.value = '';
  const name = silenceForm.name.trim();
  if (!name) {
    silenceError.value = '请填写静默名称';
    return;
  }
  const startsAt = new Date(silenceForm.startsAt).getTime();
  const endsAt = new Date(silenceForm.endsAt).getTime();
  if (!Number.isFinite(startsAt) || !Number.isFinite(endsAt)) {
    silenceError.value = '请选择开始和结束时间';
    return;
  }
  if (endsAt <= startsAt) {
    silenceError.value = '结束时间必须晚于开始时间';
    return;
  }
  const input: AlertSilenceInput = {
    name,
    startsAt,
    endsAt,
    ruleId: silenceForm.ruleId || null,
    nodeId: silenceForm.nodeId || null,
    metric: (silenceForm.metric || null) as AlertMetric | null,
  };
  silenceSaving.value = true;
  try {
    await api.createAlertSilence(input);
    silenceModalOpen.value = false;
    notice.value = '静默窗口已创建';
    await loadAll(true);
  } catch (error) {
    silenceError.value = errorText(error, '创建静默窗口失败');
  } finally {
    silenceSaving.value = false;
  }
}

function askDelete(kind: DeleteKind, id: string, name: string) {
  deleteError.value = '';
  deleteTarget.value = { kind, id, name };
}

async function confirmDelete() {
  const target = deleteTarget.value;
  if (!target || deleting.value) return;
  deleting.value = true;
  deleteError.value = '';
  try {
    if (target.kind === 'rule') await api.deleteAlertRule(target.id);
    else if (target.kind === 'channel') await api.deleteAlertChannel(target.id);
    else if (target.kind === 'silence') await api.deleteAlertSilence(target.id);
    else await api.deleteAlertEvent(target.id);
    deleteTarget.value = null;
    notice.value = '已删除';
    await loadAll(true);
  } catch (error) {
    deleteError.value = errorText(error, '删除失败');
  } finally {
    deleting.value = false;
  }
}

useIntervalFn(() => void refreshLive(), 5000);

onMounted(() => {
  void loadAll(false);
});
</script>

<template>
  <div class="mx-auto max-w-[1680px] px-4 py-5 sm:px-6">
    <div class="mb-4 flex flex-wrap items-center gap-2">
      <h1 class="page-title">告警中心</h1>
      <span v-if="status" class="inline-flex items-center gap-1.5 text-[11.5px]" :style="{ color: status.enabled ? 'var(--app-accent)' : 'var(--app-text-3)' }">
        <span class="size-1.5 rounded-full" :style="{ backgroundColor: status.enabled ? 'var(--app-accent)' : 'var(--app-text-3)' }" />
        {{ status.enabled ? `评估间隔 ${status.evaluationIntervalSeconds}s` : '未启用' }}
      </span>
      <span v-if="status && status.activeEvents > 0" class="chip" style="color: var(--app-danger)">
        活动告警 {{ status.activeEvents }}
      </span>
      <div class="ml-auto flex items-center gap-1.5">
        <UTooltip text="刷新">
          <UButton color="neutral" variant="outline" square icon="i-lucide-refresh-cw" :loading="loading" aria-label="刷新" @click="loadAll(false)" />
        </UTooltip>
        <UButton v-if="canWrite && tab === 'rules'" color="primary" icon="i-lucide-plus" @click="openRuleCreate">新建规则</UButton>
        <UButton v-else-if="canWrite && tab === 'channels' && isAdmin" color="primary" icon="i-lucide-plus" @click="openChannelCreate">新建渠道</UButton>
        <UButton v-else-if="canWrite && tab === 'silences'" color="primary" icon="i-lucide-plus" @click="openSilenceCreate">新建静默</UButton>
      </div>
    </div>

    <p v-if="pageError" class="mb-3 flex items-start justify-between gap-3 rounded-[4px] border border-[var(--app-line)] bg-[var(--app-panel)] px-3 py-2 text-[12px] text-[var(--app-danger)]">
      <span class="break-words">{{ pageError }}</span>
      <button type="button" class="shrink-0 text-[var(--app-text-3)] hover:text-[var(--app-text)]" @click="pageError = ''">关闭</button>
    </p>
    <p v-if="notice" class="mb-3 flex items-start justify-between gap-3 rounded-[4px] border border-[var(--app-line)] bg-[var(--app-panel)] px-3 py-2 text-[12px] text-[var(--app-accent)]">
      <span class="break-words">{{ notice }}</span>
      <button type="button" class="shrink-0 text-[var(--app-text-3)] hover:text-[var(--app-text)]" @click="notice = ''">关闭</button>
    </p>
    <p v-if="status && !status.enabled" class="mb-3 rounded-[4px] border border-[var(--app-line)] bg-[var(--app-panel)] px-3 py-2 text-[12px] text-[var(--app-warn)]">
      告警评估未启用，请在 config/master.toml 的 [alerts] 中设置 enabled = true
    </p>

    <div class="mb-3 flex flex-wrap items-center gap-2">
      <div class="segmented">
        <button type="button" :data-active="tab === 'rules'" @click="tab = 'rules'">
          规则
          <span class="font-mono text-[10px] opacity-70">{{ rules.length }}</span>
        </button>
        <button type="button" :data-active="tab === 'events'" @click="tab = 'events'">
          事件
          <span class="font-mono text-[10px] opacity-70">{{ eventTotal }}</span>
        </button>
        <button v-if="isAdmin" type="button" :data-active="tab === 'channels'" @click="tab = 'channels'">
          通知渠道
          <span class="font-mono text-[10px] opacity-70">{{ channels.length }}</span>
        </button>
        <button type="button" :data-active="tab === 'silences'" @click="tab = 'silences'">
          静默窗口
          <span class="font-mono text-[10px] opacity-70">{{ silences.length }}</span>
        </button>
      </div>
    </div>

    <div v-if="loading && !status" class="panel flex items-center justify-center py-20 text-[12px] text-[var(--app-text-3)]">加载中</div>
    <div v-else-if="loadError && !status" class="panel flex flex-col items-center justify-center gap-3 py-20">
      <p class="max-w-[420px] text-center text-[12.5px] text-[var(--app-text-2)]">{{ loadError }}</p>
      <UButton color="neutral" variant="outline" @click="loadAll(false)">重试</UButton>
    </div>

    <!-- Rules -->
    <section v-else-if="tab === 'rules'" class="panel overflow-hidden">
      <div class="flex h-11 items-center gap-2 border-b border-[var(--app-line)] px-3.5">
        <h2 class="section-title">规则</h2>
        <span class="font-mono text-[10.5px] text-[var(--app-text-3)]">{{ rules.length }}</span>
      </div>
      <div v-if="rules.length === 0" class="flex flex-col items-center justify-center gap-3 py-20">
        <UIcon name="i-lucide-bell-ring" class="size-6 text-[var(--app-text-3)]" />
        <p class="text-[13px] text-[var(--app-text-2)]">暂无告警规则</p>
        <UButton v-if="canWrite" color="primary" icon="i-lucide-plus" @click="openRuleCreate">新建规则</UButton>
      </div>
      <div v-else class="overflow-x-auto">
        <table class="data-table min-w-[1040px]">
          <thead>
            <tr>
              <th>名称</th>
              <th>指标</th>
              <th>条件</th>
              <th>持续</th>
              <th>级别</th>
              <th>节点范围</th>
              <th>通知渠道</th>
              <th>状态</th>
              <th class="w-[88px] text-right">操作</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="rule in rules" :key="rule.id">
              <td class="max-w-[220px]">
                <span class="block truncate text-[12.5px] font-medium text-[var(--app-text)]" :title="rule.name">{{ rule.name }}</span>
              </td>
              <td class="whitespace-nowrap text-[11.5px] text-[var(--app-text-2)]">{{ AlertMetricLabels[rule.metric] }}</td>
              <td class="whitespace-nowrap font-mono text-[11.5px] text-[var(--app-text)]">
                {{ ALERT_OPERATOR_LABELS[rule.operator] }} {{ rule.threshold }}
              </td>
              <td class="whitespace-nowrap font-mono text-[11px] text-[var(--app-text-2)]">
                {{ rule.forSeconds > 0 ? `${rule.forSeconds}s` : '立即' }}
              </td>
              <td class="whitespace-nowrap">
                <span class="inline-flex items-center gap-1.5 text-[11.5px]" :style="{ color: severityColor(rule.severity) }">
                  <span class="size-1.5 rounded-full" :style="{ backgroundColor: severityColor(rule.severity) }" />
                  {{ severityLabels[rule.severity] }}
                </span>
              </td>
              <td class="max-w-[180px] truncate text-[11.5px] text-[var(--app-text-2)]" :title="ruleScope(rule)">{{ ruleScope(rule) }}</td>
              <td class="max-w-[200px] truncate text-[11.5px] text-[var(--app-text-2)]" :title="ruleChannelLabel(rule)">{{ ruleChannelLabel(rule) }}</td>
              <td>
                <ToggleSwitch
                  :model-value="rule.enabled"
                  :disabled="!canWrite"
                  :loading="togglingRuleId === rule.id"
                  :label="rule.enabled ? '停用规则' : '启用规则'"
                  @update:model-value="toggleRule(rule)"
                />
              </td>
              <td>
                <div class="flex justify-end gap-0.5">
                  <UButton
                    color="neutral"
                    variant="ghost"
                    square
                    size="xs"
                    icon="i-lucide-pencil"
                    :disabled="!canWrite"
                    :aria-label="`编辑规则 ${rule.name}`"
                    @click="openRuleEdit(rule)"
                  />
                  <UButton
                    color="neutral"
                    variant="ghost"
                    square
                    size="xs"
                    icon="i-lucide-trash-2"
                    :disabled="!canWrite"
                    :aria-label="`删除规则 ${rule.name}`"
                    @click="askDelete('rule', rule.id, rule.name)"
                  />
                </div>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </section>

    <!-- Events -->
    <section v-else-if="tab === 'events'" class="panel overflow-hidden">
      <div class="flex min-h-11 flex-wrap items-center gap-2 border-b border-[var(--app-line)] px-3.5 py-1.5">
        <h2 class="section-title">事件</h2>
        <span class="font-mono text-[10.5px] text-[var(--app-text-3)]">{{ eventTotal }}</span>
        <div class="segmented ml-auto">
          <button type="button" :data-active="eventStatusFilter === ''" @click="setEventFilter('')">全部</button>
          <button type="button" :data-active="eventStatusFilter === 'firing'" @click="setEventFilter('firing')">告警中</button>
          <button type="button" :data-active="eventStatusFilter === 'resolved'" @click="setEventFilter('resolved')">已恢复</button>
        </div>
      </div>
      <div v-if="events.length === 0" class="flex flex-col items-center justify-center gap-3 py-20">
        <UIcon name="i-lucide-bell-off" class="size-6 text-[var(--app-text-3)]" />
        <p class="text-[13px] text-[var(--app-text-2)]">暂无告警事件</p>
      </div>
      <div v-else class="overflow-x-auto">
        <table class="data-table min-w-[1080px]">
          <thead>
            <tr>
              <th>状态</th>
              <th>级别</th>
              <th>规则</th>
              <th>节点</th>
              <th>条件</th>
              <th>开始</th>
              <th>恢复</th>
              <th>通知</th>
              <th class="w-[52px] text-right">操作</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="event in events" :key="event.id">
              <td>
                <span class="inline-flex items-center gap-1.5 whitespace-nowrap text-[11.5px]" :style="{ color: event.status === 'firing' ? 'var(--app-danger)' : 'var(--app-text-3)' }">
                  <span class="size-1.5 rounded-full" :style="{ backgroundColor: event.status === 'firing' ? 'var(--app-danger)' : 'var(--app-text-3)' }" />
                  {{ event.status === 'firing' ? '告警中' : '已恢复' }}
                </span>
              </td>
              <td class="whitespace-nowrap text-[11.5px]" :style="{ color: severityColor(event.severity) }">{{ severityLabels[event.severity] }}</td>
              <td class="max-w-[180px] truncate text-[12px] font-medium text-[var(--app-text)]" :title="event.ruleName">{{ event.ruleName }}</td>
              <td class="max-w-[140px] truncate text-[11.5px] text-[var(--app-text-2)]" :title="event.nodeName">{{ event.nodeName }}</td>
              <td class="max-w-[300px] truncate font-mono text-[11px] text-[var(--app-text-2)]" :title="event.message">{{ eventCondition(event) }}</td>
              <td class="whitespace-nowrap font-mono text-[11px] text-[var(--app-text-2)]">{{ formatDateTime(event.startedAt) }}</td>
              <td class="whitespace-nowrap font-mono text-[11px] text-[var(--app-text-2)]">{{ event.resolvedAt ? formatDateTime(event.resolvedAt) : '--' }}</td>
              <td class="whitespace-nowrap text-[11px]" :style="{ color: eventNotify(event).color }">
                <span :title="event.notifyError || undefined">{{ eventNotify(event).label }}</span>
              </td>
              <td>
                <div class="flex justify-end">
                  <UButton
                    color="neutral"
                    variant="ghost"
                    square
                    size="xs"
                    icon="i-lucide-trash-2"
                    :disabled="!canWrite"
                    :aria-label="`删除事件 ${event.ruleName}`"
                    @click="askDelete('event', event.id, event.message)"
                  />
                </div>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
      <div v-if="events.length < eventTotal" class="border-t border-[var(--app-line)] px-3.5 py-2.5 text-center">
        <UButton color="neutral" variant="ghost" size="xs" :loading="loadingMore" @click="loadMoreEvents">加载更多</UButton>
      </div>
    </section>

    <!-- Channels -->
    <section v-else-if="tab === 'channels' && isAdmin" class="panel overflow-hidden">
      <div class="flex h-11 items-center gap-2 border-b border-[var(--app-line)] px-3.5">
        <h2 class="section-title">通知渠道</h2>
        <span class="font-mono text-[10.5px] text-[var(--app-text-3)]">{{ channels.length }}</span>
      </div>
      <div v-if="channels.length === 0" class="flex flex-col items-center justify-center gap-3 py-20">
        <UIcon name="i-lucide-send" class="size-6 text-[var(--app-text-3)]" />
        <p class="text-[13px] text-[var(--app-text-2)]">暂无通知渠道</p>
        <UButton color="primary" icon="i-lucide-plus" @click="openChannelCreate">新建渠道</UButton>
      </div>
      <div v-else class="overflow-x-auto">
        <table class="data-table min-w-[820px]">
          <thead>
            <tr>
              <th>名称</th>
              <th>类型</th>
              <th>目标</th>
              <th>状态</th>
              <th class="w-[180px] text-right">操作</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="channel in channels" :key="channel.id">
              <td class="max-w-[200px] truncate text-[12.5px] font-medium text-[var(--app-text)]" :title="channel.name">{{ channel.name }}</td>
              <td><span class="chip">{{ channelTypeLabels[channel.type] }}</span></td>
              <td class="max-w-[380px] truncate font-mono text-[11px] text-[var(--app-text-2)]" :title="channelTarget(channel)">{{ channelTarget(channel) }}</td>
              <td>
                <span class="inline-flex items-center gap-1.5 text-[11.5px]" :style="{ color: channel.enabled ? 'var(--app-accent)' : 'var(--app-text-3)' }">
                  <span class="size-1.5 rounded-full" :style="{ backgroundColor: channel.enabled ? 'var(--app-accent)' : 'var(--app-text-3)' }" />
                  {{ channel.enabled ? '已启用' : '已停用' }}
                </span>
              </td>
              <td>
                <div class="flex items-center justify-end gap-1">
                  <UButton
                    color="neutral"
                    variant="outline"
                    size="xs"
                    icon="i-lucide-send"
                    :loading="testingChannelId === channel.id"
                    :disabled="!canWrite || (testingChannelId !== null && testingChannelId !== channel.id)"
                    @click="testChannel(channel)"
                  >
                    测试
                  </UButton>
                  <UButton
                    color="neutral"
                    variant="ghost"
                    square
                    size="xs"
                    icon="i-lucide-pencil"
                    :disabled="!canWrite"
                    :aria-label="`编辑渠道 ${channel.name}`"
                    @click="openChannelEdit(channel)"
                  />
                  <UButton
                    color="neutral"
                    variant="ghost"
                    square
                    size="xs"
                    icon="i-lucide-trash-2"
                    :disabled="!canWrite"
                    :aria-label="`删除渠道 ${channel.name}`"
                    @click="askDelete('channel', channel.id, channel.name)"
                  />
                </div>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </section>

    <!-- Silences -->
    <section v-else class="panel overflow-hidden">
      <div class="flex h-11 items-center gap-2 border-b border-[var(--app-line)] px-3.5">
        <h2 class="section-title">静默窗口</h2>
        <span class="font-mono text-[10.5px] text-[var(--app-text-3)]">{{ silences.length }}</span>
      </div>
      <div v-if="silences.length === 0" class="flex flex-col items-center justify-center gap-3 py-20">
        <UIcon name="i-lucide-bell-off" class="size-6 text-[var(--app-text-3)]" />
        <p class="text-[13px] text-[var(--app-text-2)]">暂无静默窗口</p>
        <UButton v-if="canWrite" color="primary" icon="i-lucide-plus" @click="openSilenceCreate">新建静默</UButton>
      </div>
      <div v-else class="overflow-x-auto">
        <table class="data-table min-w-[860px]">
          <thead>
            <tr>
              <th>名称</th>
              <th>范围</th>
              <th>开始</th>
              <th>结束</th>
              <th>状态</th>
              <th class="w-[52px] text-right">操作</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="silence in silences" :key="silence.id">
              <td class="max-w-[180px] truncate text-[12.5px] font-medium text-[var(--app-text)]" :title="silence.name">{{ silence.name }}</td>
              <td class="max-w-[280px] truncate text-[11.5px] text-[var(--app-text-2)]" :title="silenceScope(silence)">{{ silenceScope(silence) }}</td>
              <td class="whitespace-nowrap font-mono text-[11px] text-[var(--app-text-2)]">{{ formatDateTime(silence.startsAt) }}</td>
              <td class="whitespace-nowrap font-mono text-[11px] text-[var(--app-text-2)]">{{ formatDateTime(silence.endsAt) }}</td>
              <td class="whitespace-nowrap">
                <span class="inline-flex items-center gap-1.5 text-[11.5px]" :style="{ color: silenceState(silence).color }">
                  <span class="size-1.5 rounded-full" :style="{ backgroundColor: silenceState(silence).color }" />
                  {{ silenceState(silence).label }}
                </span>
              </td>
              <td>
                <div class="flex justify-end">
                  <UButton
                    color="neutral"
                    variant="ghost"
                    square
                    size="xs"
                    icon="i-lucide-trash-2"
                    :disabled="!canWrite"
                    :aria-label="`删除静默窗口 ${silence.name}`"
                    @click="askDelete('silence', silence.id, silence.name)"
                  />
                </div>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </section>

    <!-- Rule modal -->
    <UModal
      v-model:open="ruleModalOpen"
      :ui="{
        content: 'w-[94vw] max-w-[560px] overflow-hidden p-0',
        header: 'p-0',
        body: 'p-0',
        footer: 'border-t border-[var(--app-line)] px-4 py-3',
      }"
    >
      <template #header="{ close }">
        <div class="flex w-full items-center justify-between border-b border-[var(--app-line)] py-3 pl-4 pr-2">
          <h2 class="text-[14px] font-semibold text-[var(--app-text)]">{{ editingRule ? '编辑规则' : '新建规则' }}</h2>
          <UButton color="neutral" variant="ghost" square size="sm" icon="i-lucide-x" aria-label="关闭" :disabled="ruleSaving" @click="close" />
        </div>
      </template>
      <template #body>
        <div class="max-h-[66vh] space-y-3.5 overflow-y-auto px-4 py-4">
          <label class="block">
            <span class="field-label mb-1.5 block">名称</span>
            <input v-model="ruleForm.name" class="field-input" type="text" maxlength="80" :disabled="ruleSaving" />
          </label>
          <div class="grid grid-cols-2 gap-3 sm:grid-cols-3">
            <label class="block">
              <span class="field-label mb-1.5 block">指标</span>
              <select v-model="ruleForm.metric" class="field-input text-[12px]" :disabled="ruleSaving">
                <option v-for="item in metricOptions" :key="item.value" :value="item.value">{{ item.label }}</option>
              </select>
            </label>
            <label class="block">
              <span class="field-label mb-1.5 block">条件</span>
              <select v-model="ruleForm.operator" class="field-input text-[12px]" :disabled="ruleSaving">
                <option v-for="item in operatorOptions" :key="item.value" :value="item.value">{{ item.label }}</option>
              </select>
            </label>
            <label class="block">
              <span class="field-label mb-1.5 block">阈值</span>
              <input v-model.number="ruleForm.threshold" class="field-input font-mono" type="number" step="any" :disabled="ruleSaving" />
            </label>
            <label class="block">
              <span class="field-label mb-1.5 block">持续时间 (秒)</span>
              <input v-model.number="ruleForm.forSeconds" class="field-input font-mono" type="number" min="0" max="3600" step="1" :disabled="ruleSaving" />
            </label>
            <label class="block">
              <span class="field-label mb-1.5 block">级别</span>
              <select v-model="ruleForm.severity" class="field-input text-[12px]" :disabled="ruleSaving">
                <option v-for="item in severityOptions" :key="item.value" :value="item.value">{{ item.label }}</option>
              </select>
            </label>
            <div class="flex items-end justify-between gap-2 pb-1.5">
              <span class="text-[12px] text-[var(--app-text-2)]">启用规则</span>
              <ToggleSwitch v-model="ruleForm.enabled" :disabled="ruleSaving" label="启用规则" />
            </div>
          </div>
          <div>
            <div class="mb-1.5 flex items-center justify-between">
              <span class="field-label">节点范围{{ ruleForm.nodeIds.length === 0 ? ' · 全部节点' : ` · 已选 ${ruleForm.nodeIds.length}` }}</span>
              <button
                v-if="ruleForm.nodeIds.length > 0"
                type="button"
                class="text-[11px] text-[var(--app-accent)] hover:text-[var(--app-accent-strong)]"
                :disabled="ruleSaving"
                @click="ruleForm.nodeIds = []"
              >
                清空
              </button>
            </div>
            <div class="max-h-[150px] overflow-y-auto rounded-[4px] border border-[var(--app-line)]">
              <p v-if="nodesStore.nodes.length === 0" class="px-2.5 py-3 text-[11.5px] text-[var(--app-text-3)]">暂无节点</p>
              <label
                v-for="node in nodesStore.nodes"
                :key="node.id"
                class="flex cursor-pointer items-center gap-2 border-b border-[var(--app-line)] px-2.5 py-1.5 last:border-b-0 hover:bg-[var(--app-panel-2)]"
              >
                <input
                  type="checkbox"
                  class="accent-[var(--app-accent)]"
                  :checked="ruleForm.nodeIds.includes(node.id)"
                  :disabled="ruleSaving"
                  @change="toggleRuleNode(node.id)"
                />
                <span class="status-dot" :data-online="node.status === 'online'" />
                <span class="truncate text-[12px] text-[var(--app-text)]">{{ node.name }}</span>
                <span class="ml-auto truncate font-mono text-[10.5px] text-[var(--app-text-3)]">{{ node.hostname }}</span>
              </label>
            </div>
          </div>
          <div v-if="isAdmin">
            <div class="mb-1.5 flex items-center justify-between">
              <span class="field-label">通知渠道{{ ruleForm.channelIds.length === 0 ? ' · 不通知' : ` · 已选 ${ruleForm.channelIds.length}` }}</span>
              <button
                v-if="ruleForm.channelIds.length > 0"
                type="button"
                class="text-[11px] text-[var(--app-accent)] hover:text-[var(--app-accent-strong)]"
                :disabled="ruleSaving"
                @click="ruleForm.channelIds = []"
              >
                清空
              </button>
            </div>
            <div class="max-h-[130px] overflow-y-auto rounded-[4px] border border-[var(--app-line)]">
              <p v-if="channels.length === 0" class="px-2.5 py-3 text-[11.5px] text-[var(--app-text-3)]">暂无通知渠道</p>
              <label
                v-for="channel in channels"
                :key="channel.id"
                class="flex cursor-pointer items-center gap-2 border-b border-[var(--app-line)] px-2.5 py-1.5 last:border-b-0 hover:bg-[var(--app-panel-2)]"
              >
                <input
                  type="checkbox"
                  class="accent-[var(--app-accent)]"
                  :checked="ruleForm.channelIds.includes(channel.id)"
                  :disabled="ruleSaving"
                  @change="toggleRuleChannel(channel.id)"
                />
                <span class="truncate text-[12px] text-[var(--app-text)]">{{ channel.name }}</span>
                <span class="chip ml-auto shrink-0">{{ channelTypeLabels[channel.type] }}</span>
                <span v-if="!channel.enabled" class="shrink-0 text-[10.5px] text-[var(--app-text-3)]">已停用</span>
              </label>
            </div>
          </div>
          <p v-if="ruleError" class="break-words rounded-[4px] border border-[var(--app-line)] bg-[var(--app-danger-soft)] px-3 py-2 font-mono text-[11px] text-[var(--app-danger)]">{{ ruleError }}</p>
        </div>
      </template>
      <template #footer>
        <div class="flex w-full items-center justify-end gap-2">
          <UButton color="neutral" variant="ghost" :disabled="ruleSaving" @click="ruleModalOpen = false">取消</UButton>
          <UButton color="primary" icon="i-lucide-check" :loading="ruleSaving" @click="saveRule">保存</UButton>
        </div>
      </template>
    </UModal>

    <!-- Channel modal -->
    <UModal
      v-model:open="channelModalOpen"
      :ui="{
        content: 'w-[94vw] max-w-[520px] overflow-hidden p-0',
        header: 'p-0',
        body: 'p-0',
        footer: 'border-t border-[var(--app-line)] px-4 py-3',
      }"
    >
      <template #header="{ close }">
        <div class="flex w-full items-center justify-between border-b border-[var(--app-line)] py-3 pl-4 pr-2">
          <h2 class="text-[14px] font-semibold text-[var(--app-text)]">{{ editingChannel ? '编辑通知渠道' : '新建通知渠道' }}</h2>
          <UButton color="neutral" variant="ghost" square size="sm" icon="i-lucide-x" aria-label="关闭" :disabled="channelSaving" @click="close" />
        </div>
      </template>
      <template #body>
        <div class="max-h-[66vh] space-y-3.5 overflow-y-auto px-4 py-4">
          <div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <label class="block">
              <span class="field-label mb-1.5 block">名称</span>
              <input v-model="channelForm.name" class="field-input" type="text" maxlength="80" :disabled="channelSaving" />
            </label>
            <label class="block">
              <span class="field-label mb-1.5 block">类型</span>
              <select v-model="channelForm.type" class="field-input text-[12px]" :disabled="channelSaving">
                <option v-for="item in channelTypeOptions" :key="item.value" :value="item.value">{{ item.label }}</option>
              </select>
            </label>
          </div>

          <template v-if="channelForm.type === 'webhook'">
            <label class="block">
              <span class="field-label mb-1.5 block">地址</span>
              <input v-model="channelForm.url" class="field-input font-mono text-[12px]" type="url" placeholder="https://" :disabled="channelSaving" />
            </label>
            <label class="block">
              <span class="field-label mb-1.5 block">签名密钥</span>
              <input v-model="channelForm.secret" class="field-input font-mono text-[12px]" type="text" placeholder="可选" autocomplete="off" :disabled="channelSaving" />
            </label>
          </template>
          <template v-else-if="channelForm.type === 'email'">
            <div class="grid grid-cols-1 gap-3 sm:grid-cols-[minmax(0,1fr)_110px]">
              <label class="block">
                <span class="field-label mb-1.5 block">SMTP 主机</span>
                <input v-model="channelForm.host" class="field-input font-mono text-[12px]" type="text" :disabled="channelSaving" />
              </label>
              <label class="block">
                <span class="field-label mb-1.5 block">端口</span>
                <input v-model.number="channelForm.port" class="field-input font-mono" type="number" min="1" max="65535" :disabled="channelSaving" />
              </label>
            </div>
            <div class="flex items-center justify-between gap-2">
              <span class="text-[12px] text-[var(--app-text-2)]">SSL/TLS</span>
              <ToggleSwitch v-model="channelForm.secure" :disabled="channelSaving" label="SSL/TLS" />
            </div>
            <div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <label class="block">
                <span class="field-label mb-1.5 block">用户名</span>
                <input v-model="channelForm.username" class="field-input text-[12px]" type="text" autocomplete="off" :disabled="channelSaving" />
              </label>
              <label class="block">
                <span class="field-label mb-1.5 block">密码</span>
                <input
                  v-model="channelForm.password"
                  class="field-input text-[12px]"
                  type="password"
                  autocomplete="new-password"
                  :placeholder="editingChannel ? '留空保持不变' : ''"
                  :disabled="channelSaving"
                />
              </label>
            </div>
            <label class="block">
              <span class="field-label mb-1.5 block">发件人</span>
              <input v-model="channelForm.from" class="field-input font-mono text-[12px]" type="email" placeholder="panel@example.com" :disabled="channelSaving" />
            </label>
            <label class="block">
              <span class="field-label mb-1.5 block">收件人</span>
              <input v-model="channelForm.to" class="field-input font-mono text-[12px]" type="text" placeholder="ops@example.com, admin@example.com" :disabled="channelSaving" />
            </label>
          </template>
          <template v-else>
            <label class="block">
              <span class="field-label mb-1.5 block">Webhook 地址</span>
              <input v-model="channelForm.url" class="field-input font-mono text-[12px]" type="url" placeholder="https://" :disabled="channelSaving" />
            </label>
          </template>

          <div class="flex items-center justify-between gap-2">
            <span class="text-[12px] text-[var(--app-text-2)]">启用渠道</span>
            <ToggleSwitch v-model="channelForm.enabled" :disabled="channelSaving" label="启用渠道" />
          </div>
          <p v-if="channelError" class="break-words rounded-[4px] border border-[var(--app-line)] bg-[var(--app-danger-soft)] px-3 py-2 font-mono text-[11px] text-[var(--app-danger)]">{{ channelError }}</p>
        </div>
      </template>
      <template #footer>
        <div class="flex w-full items-center justify-end gap-2">
          <UButton color="neutral" variant="ghost" :disabled="channelSaving" @click="channelModalOpen = false">取消</UButton>
          <UButton color="primary" icon="i-lucide-check" :loading="channelSaving" @click="saveChannel">保存</UButton>
        </div>
      </template>
    </UModal>

    <!-- Silence modal -->
    <UModal
      v-model:open="silenceModalOpen"
      :ui="{
        content: 'w-[94vw] max-w-[520px] overflow-hidden p-0',
        header: 'p-0',
        body: 'p-0',
        footer: 'border-t border-[var(--app-line)] px-4 py-3',
      }"
    >
      <template #header="{ close }">
        <div class="flex w-full items-center justify-between border-b border-[var(--app-line)] py-3 pl-4 pr-2">
          <h2 class="text-[14px] font-semibold text-[var(--app-text)]">新建静默窗口</h2>
          <UButton color="neutral" variant="ghost" square size="sm" icon="i-lucide-x" aria-label="关闭" :disabled="silenceSaving" @click="close" />
        </div>
      </template>
      <template #body>
        <div class="max-h-[66vh] space-y-3.5 overflow-y-auto px-4 py-4">
          <label class="block">
            <span class="field-label mb-1.5 block">名称</span>
            <input v-model="silenceForm.name" class="field-input" type="text" maxlength="80" :disabled="silenceSaving" />
          </label>
          <div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <label class="block">
              <span class="field-label mb-1.5 block">开始时间</span>
              <input v-model="silenceForm.startsAt" class="field-input font-mono text-[12px]" type="datetime-local" :disabled="silenceSaving" />
            </label>
            <label class="block">
              <span class="field-label mb-1.5 block">结束时间</span>
              <input v-model="silenceForm.endsAt" class="field-input font-mono text-[12px]" type="datetime-local" :disabled="silenceSaving" />
            </label>
          </div>
          <div class="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <label class="block">
              <span class="field-label mb-1.5 block">规则</span>
              <select v-model="silenceForm.ruleId" class="field-input text-[12px]" :disabled="silenceSaving">
                <option value="">全部规则</option>
                <option v-for="rule in rules" :key="rule.id" :value="rule.id">{{ rule.name }}</option>
              </select>
            </label>
            <label class="block">
              <span class="field-label mb-1.5 block">节点</span>
              <select v-model="silenceForm.nodeId" class="field-input text-[12px]" :disabled="silenceSaving">
                <option value="">全部节点</option>
                <option v-for="node in nodesStore.nodes" :key="node.id" :value="node.id">{{ node.name }}</option>
              </select>
            </label>
            <label class="block">
              <span class="field-label mb-1.5 block">指标</span>
              <select v-model="silenceForm.metric" class="field-input text-[12px]" :disabled="silenceSaving">
                <option value="">全部指标</option>
                <option v-for="item in metricOptions" :key="item.value" :value="item.value">{{ item.label }}</option>
              </select>
            </label>
          </div>
          <p v-if="silenceError" class="break-words rounded-[4px] border border-[var(--app-line)] bg-[var(--app-danger-soft)] px-3 py-2 font-mono text-[11px] text-[var(--app-danger)]">{{ silenceError }}</p>
        </div>
      </template>
      <template #footer>
        <div class="flex w-full items-center justify-end gap-2">
          <UButton color="neutral" variant="ghost" :disabled="silenceSaving" @click="silenceModalOpen = false">取消</UButton>
          <UButton color="primary" icon="i-lucide-check" :loading="silenceSaving" @click="saveSilence">保存</UButton>
        </div>
      </template>
    </UModal>

    <!-- Delete confirm -->
    <UModal
      v-model:open="deleteOpen"
      :ui="{
        content: 'w-[92vw] max-w-[420px] overflow-hidden p-0',
        header: 'p-0',
        body: 'p-0',
        footer: 'border-t border-[var(--app-line)] px-4 py-3',
      }"
    >
      <template #header="{ close }">
        <div class="flex w-full items-center justify-between border-b border-[var(--app-line)] py-3 pl-4 pr-2">
          <h2 class="text-[14px] font-semibold text-[var(--app-text)]">{{ deleteLabel }}</h2>
          <UButton color="neutral" variant="ghost" square size="sm" icon="i-lucide-x" aria-label="关闭" :disabled="deleting" @click="close" />
        </div>
      </template>
      <template #body>
        <div class="space-y-2 px-4 py-4">
          <p class="break-words text-[12.5px] text-[var(--app-text-2)]">确定删除「{{ deleteTarget?.name }}」？</p>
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
