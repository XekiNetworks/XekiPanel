import { createHmac, randomUUID } from 'node:crypto';
import nodemailer from 'nodemailer';
import type { FastifyBaseLogger } from 'fastify';
import {
  ALERT_OPERATOR_LABELS,
  AlertMetricLabels,
  type AlertChannel,
  type AlertChannelInput,
  type AlertEvent,
  type AlertMetric,
  type AlertOperator,
  type AlertRule,
  type AlertRuleInput,
  type AlertSilence,
  type AlertSilenceInput,
  type AlertStatus,
  type TelemetryMetrics,
  type TelemetryUpdate,
} from '@xekipanel/protocol';
import type { MasterConfig } from '../config/index.js';
import type {
  AlertChannelRow,
  AlertEventRow,
  AlertRepository,
  AlertRuleRow,
  AlertSilenceRow,
} from '../db/repositories/alerts.js';
import { AppError } from '../errors.js';
import type { NodeService } from './node-service.js';
import type { TelemetryService } from './telemetry-service.js';

type FetchImpl = typeof fetch;

function parseJson<T>(raw: string, fallback: T): T {
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function ruleView(row: AlertRuleRow): AlertRule {
  return {
    id: row.id,
    name: row.name,
    metric: row.metric,
    operator: row.operator,
    threshold: row.threshold,
    forSeconds: row.for_seconds,
    severity: row.severity,
    nodeIds: parseJson<string[]>(row.node_ids_json, []),
    channelIds: parseJson<string[]>(row.channel_ids_json, []),
    enabled: row.enabled === 1,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function channelView(row: AlertChannelRow): AlertChannel {
  return {
    id: row.id,
    name: row.name,
    type: row.type,
    config: parseJson<Record<string, unknown>>(row.config_json, {}),
    enabled: row.enabled === 1,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function silenceView(row: AlertSilenceRow): AlertSilence {
  return {
    id: row.id,
    name: row.name,
    startsAt: row.starts_at,
    endsAt: row.ends_at,
    ruleId: row.rule_id,
    nodeId: row.node_id,
    metric: row.metric,
    createdAt: row.created_at,
  };
}

function eventView(row: AlertEventRow): AlertEvent {
  return {
    id: row.id,
    ruleId: row.rule_id,
    ruleName: row.rule_name,
    nodeId: row.node_id,
    nodeName: row.node_name,
    metric: row.metric,
    operator: row.operator,
    threshold: row.threshold,
    value: row.value,
    severity: row.severity,
    status: row.status,
    message: row.message,
    startedAt: row.started_at,
    resolvedAt: row.resolved_at,
    notifiedAt: row.notified_at,
    notifyError: row.notify_error,
  };
}

function requireHttpUrl(value: unknown, label: string): string {
  if (typeof value !== 'string' || !/^https?:\/\//i.test(value.trim())) {
    throw new AppError(400, 'invalid_params', `${label} 必须是有效的 http(s) 地址`);
  }
  try {
    new URL(value.trim());
  } catch {
    throw new AppError(400, 'invalid_params', `${label} 必须是有效的 http(s) 地址`);
  }
  return value.trim();
}

function optionalString(value: unknown, max = 500): string {
  if (value === undefined || value === null) return '';
  if (typeof value !== 'string') throw new AppError(400, 'invalid_params', '渠道配置格式无效');
  return value.trim().slice(0, max);
}

export function normalizeChannelConfig(type: AlertChannelRow['type'], raw: Record<string, unknown>): Record<string, unknown> {
  if (type === 'webhook') {
    return { url: requireHttpUrl(raw.url, 'Webhook 地址'), secret: optionalString(raw.secret, 300) };
  }
  if (type === 'dingtalk' || type === 'feishu' || type === 'wecom') {
    return { url: requireHttpUrl(raw.url, 'Webhook 地址') };
  }
  if (type === 'email') {
    const host = optionalString(raw.host, 200);
    if (!host) throw new AppError(400, 'invalid_params', '请填写 SMTP 主机');
    const port = Number(raw.port);
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw new AppError(400, 'invalid_params', 'SMTP 端口无效');
    const from = optionalString(raw.from, 200);
    const toRaw = raw.to;
    const toList = (Array.isArray(toRaw) ? toRaw : String(toRaw ?? '').split(/[\s,;]+/))
      .map((item) => String(item).trim())
      .filter((item) => item.length > 0);
    if (!from || !/^[^\s@]+@[^\s@]+$/.test(from)) throw new AppError(400, 'invalid_params', '发件人邮箱格式无效');
    if (toList.length === 0 || toList.some((item) => !/^[^\s@]+@[^\s@]+$/.test(item))) {
      throw new AppError(400, 'invalid_params', '收件人邮箱格式无效');
    }
    return {
      host,
      port,
      secure: raw.secure === true,
      username: optionalString(raw.username, 200),
      password: optionalString(raw.password, 300),
      from,
      to: toList.slice(0, 20),
    };
  }
  throw new AppError(400, 'invalid_params', '不支持的告警渠道类型');
}

function metricValue(metrics: TelemetryMetrics, metric: AlertMetric): number | null {
  switch (metric) {
    case 'cpuPercent':
      return metrics.cpuPercent;
    case 'memoryPercent':
      return metrics.memory.usagePercent;
    case 'diskPercent':
      return metrics.disk.usagePercent;
    case 'load1':
      return metrics.load1;
    case 'load5':
      return metrics.load5;
    case 'load15':
      return metrics.load15;
    case 'netRx':
      return metrics.network.rxBytesPerSec;
    case 'netTx':
      return metrics.network.txBytesPerSec;
    default:
      return null;
  }
}

function compare(value: number, operator: AlertOperator, threshold: number): boolean {
  switch (operator) {
    case 'gt':
      return value > threshold;
    case 'gte':
      return value >= threshold;
    case 'lt':
      return value < threshold;
    case 'lte':
      return value <= threshold;
    default:
      return false;
  }
}

function displayValue(value: number): string {
  if (Math.abs(value) >= 1000) return value.toFixed(0);
  return Number.isInteger(value) ? String(value) : value.toFixed(2);
}

function eventMessage(rule: AlertRuleRow, nodeName: string, value: number, resolved: boolean): string {
  const metric = AlertMetricLabels[rule.metric];
  if (resolved) return `已恢复: ${rule.name} · ${nodeName} · ${metric} = ${displayValue(value)}`;
  return `${rule.name} · ${nodeName} · ${metric} = ${displayValue(value)} (${ALERT_OPERATOR_LABELS[rule.operator]} ${rule.threshold})`;
}

interface PendingState {
  since: number;
}

export class AlertService {
  private timer?: NodeJS.Timeout;
  private ticking = false;
  private readonly pending = new Map<string, PendingState>();

  constructor(
    private readonly deps: {
      repo: AlertRepository;
      nodes: NodeService;
      telemetry: TelemetryService;
      config: MasterConfig['alerts'];
      logger: FastifyBaseLogger;
      fetchImpl?: FetchImpl;
    },
  ) {}

  private get fetchImpl(): FetchImpl {
    return this.deps.fetchImpl ?? fetch;
  }

  listRules(): AlertRule[] {
    return this.deps.repo.listRules().map(ruleView);
  }

  createRule(input: AlertRuleInput): AlertRule {
    const now = Date.now();
    const row: AlertRuleRow = {
      id: randomUUID(),
      name: input.name,
      metric: input.metric,
      operator: input.operator,
      threshold: input.threshold,
      for_seconds: input.forSeconds ?? 0,
      severity: input.severity ?? 'warning',
      node_ids_json: JSON.stringify([...new Set(input.nodeIds ?? [])]),
      channel_ids_json: JSON.stringify([...new Set(input.channelIds ?? [])]),
      enabled: (input.enabled ?? true) ? 1 : 0,
      created_at: now,
      updated_at: now,
    };
    this.deps.repo.insertRule(row);
    return ruleView(row);
  }

  updateRule(id: string, input: AlertRuleInput): AlertRule {
    const row = this.deps.repo.findRule(id);
    if (!row) throw new AppError(404, 'not_found', '告警规则不存在');
    row.name = input.name;
    row.metric = input.metric;
    row.operator = input.operator;
    row.threshold = input.threshold;
    row.for_seconds = input.forSeconds ?? 0;
    row.severity = input.severity ?? row.severity;
    row.node_ids_json = JSON.stringify([...new Set(input.nodeIds ?? [])]);
    row.channel_ids_json = JSON.stringify([...new Set(input.channelIds ?? [])]);
    row.enabled = (input.enabled ?? true) ? 1 : 0;
    row.updated_at = Date.now();
    this.deps.repo.updateRule(row);
    return ruleView(row);
  }

  deleteRule(id: string): void {
    if (!this.deps.repo.findRule(id)) throw new AppError(404, 'not_found', '告警规则不存在');
    this.deps.repo.deleteRule(id);
  }

  listChannels(): AlertChannel[] {
    return this.deps.repo.listChannels().map(channelView);
  }

  createChannel(input: AlertChannelInput): AlertChannel {
    const config = normalizeChannelConfig(input.type, input.config ?? {});
    const now = Date.now();
    const row: AlertChannelRow = {
      id: randomUUID(),
      name: input.name,
      type: input.type,
      config_json: JSON.stringify(config),
      enabled: (input.enabled ?? true) ? 1 : 0,
      created_at: now,
      updated_at: now,
    };
    this.deps.repo.insertChannel(row);
    return channelView(row);
  }

  updateChannel(id: string, input: AlertChannelInput): AlertChannel {
    const row = this.deps.repo.findChannel(id);
    if (!row) throw new AppError(404, 'not_found', '通知渠道不存在');
    const existing = parseJson<Record<string, unknown>>(row.config_json, {});
    const nextConfig = { ...(input.config ?? {}) };
    if (input.type === 'email' && !nextConfig.password && existing.password) nextConfig.password = existing.password;
    const config = normalizeChannelConfig(input.type, nextConfig);
    row.name = input.name;
    row.type = input.type;
    row.config_json = JSON.stringify(config);
    row.enabled = (input.enabled ?? row.enabled === 1) ? 1 : 0;
    row.updated_at = Date.now();
    this.deps.repo.updateChannel(row);
    return channelView(row);
  }

  deleteChannel(id: string): void {
    if (!this.deps.repo.findChannel(id)) throw new AppError(404, 'not_found', '通知渠道不存在');
    this.deps.repo.deleteChannel(id);
  }

  async testChannel(id: string): Promise<{ ok: true; output: string }> {
    const row = this.deps.repo.findChannel(id);
    if (!row) throw new AppError(404, 'not_found', '通知渠道不存在');
    const now = Date.now();
    const payload = {
      event: 'test',
      title: 'XekiPanel 告警渠道测试',
      message: '这是一条来自 XekiPanel 的测试通知',
      status: 'firing' as const,
      severity: 'info' as const,
      ruleName: '测试通知',
      nodeName: 'XekiPanel',
      metricLabel: '',
      value: 0,
      threshold: 0,
      timestamp: now,
    };
    try {
      await this.sendToRow(row, payload);
    } catch (error) {
      throw new AppError(422, 'notify_failed', `测试通知发送失败: ${error instanceof Error ? error.message : String(error)}`);
    }
    return { ok: true, output: '测试通知已发送' };
  }

  listSilences(): AlertSilence[] {
    return this.deps.repo.listSilences().map(silenceView);
  }

  createSilence(input: AlertSilenceInput): AlertSilence {
    const now = Date.now();
    const row: AlertSilenceRow = {
      id: randomUUID(),
      name: input.name,
      starts_at: input.startsAt,
      ends_at: input.endsAt,
      rule_id: input.ruleId ?? null,
      node_id: input.nodeId ?? null,
      metric: input.metric ?? null,
      created_at: now,
    };
    this.deps.repo.insertSilence(row);
    return silenceView(row);
  }

  deleteSilence(id: string): void {
    this.deps.repo.deleteSilence(id);
  }

  listEvents(filter: { limit: number; offset: number; status?: string }): { events: AlertEvent[]; total: number } {
    const result = this.deps.repo.listEvents(filter);
    return { events: result.rows.map(eventView), total: result.total };
  }

  deleteEvent(id: string): void {
    this.deps.repo.deleteEvent(id);
  }

  status(): AlertStatus {
    return {
      enabled: this.deps.config.enabled,
      evaluationIntervalSeconds: this.deps.config.evaluation_interval_seconds,
      activeEvents: this.deps.repo.countActiveEvents(),
    };
  }

  start(): void {
    const intervalMs = this.deps.config.evaluation_interval_seconds * 1000;
    this.timer = setInterval(() => {
      void this.evaluateOnce().catch((error) => this.deps.logger.error({ err: error }, 'alert evaluation failed'));
    }, intervalMs);
    this.timer.unref?.();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
  }

  async evaluateOnce(now = Date.now()): Promise<void> {
    if (!this.deps.config.enabled) return;
    if (this.ticking) return;
    this.ticking = true;
    try {
      const rules = this.deps.repo.listRules().filter((rule) => rule.enabled === 1);
      if (rules.length === 0) return;
      const nodes = this.deps.nodes.listNodes();
      const latest = new Map<string, TelemetryUpdate>();
      for (const node of nodes) {
        const update = this.deps.telemetry.latestFor(node.id);
        if (update) latest.set(node.id, update);
      }
      const silences = this.deps.repo.listSilences().filter((item) => item.starts_at <= now && item.ends_at > now);
      for (const rule of rules) {
        for (const node of nodes) {
          const update = latest.get(node.id);
          if (!update) continue;
          const scope = parseJson<string[]>(rule.node_ids_json, []);
          if (scope.length > 0 && !scope.includes(node.id)) continue;
          const value = metricValue(update.metrics, rule.metric);
          if (value === null || !Number.isFinite(value)) continue;
          if (this.isSilenced(silences, rule, node.id)) continue;
          const key = `${rule.id}:${node.id}`;
          if (compare(value, rule.operator, rule.threshold)) {
            let state = this.pending.get(key);
            if (!state) {
              state = { since: now };
              this.pending.set(key, state);
            }
            if (now - state.since < rule.for_seconds * 1000) continue;
            let event = this.deps.repo.findFiring(rule.id, node.id);
            if (!event) {
              const message = eventMessage(rule, node.name, value, false);
              event = {
                id: randomUUID(),
                rule_id: rule.id,
                rule_name: rule.name,
                node_id: node.id,
                node_name: node.name,
                metric: rule.metric,
                operator: rule.operator,
                threshold: rule.threshold,
                value,
                severity: rule.severity,
                status: 'firing',
                message,
                started_at: state.since,
                resolved_at: null,
                notified_at: null,
                notify_error: '',
              };
              this.deps.repo.insertEvent(event);
              await this.notify(rule, event, false);
            } else if (event.value !== value) {
              event.value = value;
              event.message = eventMessage(rule, node.name, value, false);
              this.deps.repo.updateEvent(event);
            }
          } else {
            this.pending.delete(key);
            const event = this.deps.repo.findFiring(rule.id, node.id);
            if (event) {
              event.status = 'resolved';
              event.resolved_at = now;
              event.value = value;
              event.message = eventMessage(rule, node.name, value, true);
              this.deps.repo.updateEvent(event);
              await this.notify(rule, event, true);
            }
          }
        }
      }
    } finally {
      this.ticking = false;
    }
  }

  private isSilenced(silences: AlertSilenceRow[], rule: AlertRuleRow, nodeId: string): boolean {
    return silences.some((item) => {
      if (item.rule_id && item.rule_id !== rule.id) return false;
      if (item.node_id && item.node_id !== nodeId) return false;
      if (item.metric && item.metric !== rule.metric) return false;
      return true;
    });
  }

  private async notify(rule: AlertRuleRow, event: AlertEventRow, resolved: boolean): Promise<void> {
    const channelIds = parseJson<string[]>(rule.channel_ids_json, []);
    if (channelIds.length === 0) return;
    const errors: string[] = [];
    const payload = {
      event: resolved ? 'resolved' : 'firing',
      title: resolved ? `[已恢复] ${event.rule_name}` : `[${event.severity}] ${event.rule_name}`,
      message: event.message,
      status: event.status,
      severity: event.severity,
      ruleId: event.rule_id,
      ruleName: event.rule_name,
      nodeId: event.node_id,
      nodeName: event.node_name,
      metric: event.metric,
      metricLabel: AlertMetricLabels[event.metric],
      value: event.value,
      threshold: event.threshold,
      startedAt: event.started_at,
      resolvedAt: event.resolved_at,
      timestamp: Date.now(),
    };
    for (const channelId of channelIds) {
      const channel = this.deps.repo.findChannel(channelId);
      if (!channel || channel.enabled !== 1) continue;
      try {
        await this.sendToRow(channel, payload);
      } catch (error) {
        errors.push(`${channel.name}: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    event.notified_at = Date.now();
    event.notify_error = errors.join('; ').slice(0, 800);
    this.deps.repo.updateEvent(event);
  }

  private async sendToRow(
    channel: AlertChannelRow,
    payload: {
      title: string;
      message: string;
      status: string;
      severity: string;
      ruleName: string;
      nodeName: string;
      metricLabel: string;
      value: number;
      threshold: number;
      timestamp: number;
      [key: string]: unknown;
    },
  ): Promise<void> {
    const config = parseJson<Record<string, unknown>>(channel.config_json, {});
    const text = `${payload.title}\n${payload.message}`;
    if (channel.type === 'email') {
      const transport = nodemailer.createTransport({
        host: String(config.host ?? ''),
        port: Number(config.port ?? 25),
        secure: config.secure === true,
        auth: config.username ? { user: String(config.username), pass: String(config.password ?? '') } : undefined,
        connectionTimeout: 10_000,
        greetingTimeout: 10_000,
        socketTimeout: 15_000,
      });
      try {
        await transport.sendMail({
          from: String(config.from ?? ''),
          to: (config.to as string[] | undefined)?.join(', ') ?? '',
          subject: payload.title,
          text,
        });
      } finally {
        transport.close();
      }
      return;
    }
    const url = String(config.url ?? '');
    let body: unknown;
    let headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (channel.type === 'dingtalk') {
      body = { msgtype: 'text', text: { content: text } };
    } else if (channel.type === 'feishu') {
      body = { msg_type: 'text', content: { text } };
    } else if (channel.type === 'wecom') {
      body = { msgtype: 'text', text: { content: text } };
    } else {
      const raw = JSON.stringify(payload);
      body = payload;
      const secret = String(config.secret ?? '');
      if (secret) {
        headers = { ...headers, 'X-Xekipanel-Signature': `sha256=${createHmac('sha256', secret).update(raw).digest('hex')}` };
      }
    }
    const response = await this.fetchImpl(url, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(10_000),
    });
    const responseText = await response.text().catch(() => '');
    if (!response.ok) throw new Error(`HTTP ${response.status}${responseText ? `: ${responseText.slice(0, 120)}` : ''}`);
    if (channel.type === 'dingtalk' || channel.type === 'feishu' || channel.type === 'wecom') {
      try {
        const json = JSON.parse(responseText) as { errcode?: number; code?: number; msg?: string; errmsg?: string };
        const code = json.errcode ?? json.code;
        if (code !== undefined && code !== 0) {
          throw new Error(json.errmsg ?? json.msg ?? `服务商返回错误码 ${code}`);
        }
      } catch (error) {
        if (error instanceof SyntaxError) return;
        throw error;
      }
    }
  }
}
