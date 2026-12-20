import type {
  AlertChannelType,
  AlertMetric,
  AlertOperator,
  AlertSeverity,
} from '@xekipanel/protocol';
import type { Database } from '../database.js';

export interface AlertRuleRow {
  id: string;
  name: string;
  metric: AlertMetric;
  operator: AlertOperator;
  threshold: number;
  for_seconds: number;
  severity: AlertSeverity;
  node_ids_json: string;
  channel_ids_json: string;
  enabled: number;
  created_at: number;
  updated_at: number;
}

export interface AlertChannelRow {
  id: string;
  name: string;
  type: AlertChannelType;
  config_json: string;
  enabled: number;
  created_at: number;
  updated_at: number;
}

export interface AlertSilenceRow {
  id: string;
  name: string;
  starts_at: number;
  ends_at: number;
  rule_id: string | null;
  node_id: string | null;
  metric: AlertMetric | null;
  created_at: number;
}

export interface AlertEventRow {
  id: string;
  rule_id: string;
  rule_name: string;
  node_id: string;
  node_name: string;
  metric: AlertMetric;
  operator: AlertOperator;
  threshold: number;
  value: number;
  severity: AlertSeverity;
  status: 'firing' | 'resolved';
  message: string;
  started_at: number;
  resolved_at: number | null;
  notified_at: number | null;
  notify_error: string;
}

export class AlertRepository {
  constructor(private readonly db: Database) {}

  listRules(): AlertRuleRow[] {
    return this.db.all<AlertRuleRow>('SELECT * FROM alert_rules ORDER BY created_at ASC');
  }

  findRule(id: string): AlertRuleRow | undefined {
    return this.db.get<AlertRuleRow>('SELECT * FROM alert_rules WHERE id = ?', [id]);
  }

  insertRule(row: AlertRuleRow): void {
    this.db.run(
      `INSERT INTO alert_rules (id, name, metric, operator, threshold, for_seconds, severity, node_ids_json, channel_ids_json, enabled, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [row.id, row.name, row.metric, row.operator, row.threshold, row.for_seconds, row.severity, row.node_ids_json, row.channel_ids_json, row.enabled, row.created_at, row.updated_at],
    );
  }

  updateRule(row: AlertRuleRow): void {
    this.db.run(
      `UPDATE alert_rules SET name = ?, metric = ?, operator = ?, threshold = ?, for_seconds = ?, severity = ?, node_ids_json = ?, channel_ids_json = ?, enabled = ?, updated_at = ? WHERE id = ?`,
      [row.name, row.metric, row.operator, row.threshold, row.for_seconds, row.severity, row.node_ids_json, row.channel_ids_json, row.enabled, row.updated_at, row.id],
    );
  }

  deleteRule(id: string): void {
    this.db.run('DELETE FROM alert_rules WHERE id = ?', [id]);
  }

  listChannels(): AlertChannelRow[] {
    return this.db.all<AlertChannelRow>('SELECT * FROM alert_channels ORDER BY created_at ASC');
  }

  findChannel(id: string): AlertChannelRow | undefined {
    return this.db.get<AlertChannelRow>('SELECT * FROM alert_channels WHERE id = ?', [id]);
  }

  insertChannel(row: AlertChannelRow): void {
    this.db.run(
      `INSERT INTO alert_channels (id, name, type, config_json, enabled, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [row.id, row.name, row.type, row.config_json, row.enabled, row.created_at, row.updated_at],
    );
  }

  updateChannel(row: AlertChannelRow): void {
    this.db.run('UPDATE alert_channels SET name = ?, type = ?, config_json = ?, enabled = ?, updated_at = ? WHERE id = ?', [
      row.name,
      row.type,
      row.config_json,
      row.enabled,
      row.updated_at,
      row.id,
    ]);
  }

  deleteChannel(id: string): void {
    this.db.run('DELETE FROM alert_channels WHERE id = ?', [id]);
  }

  listSilences(): AlertSilenceRow[] {
    return this.db.all<AlertSilenceRow>('SELECT * FROM alert_silences ORDER BY starts_at DESC');
  }

  insertSilence(row: AlertSilenceRow): void {
    this.db.run(
      'INSERT INTO alert_silences (id, name, starts_at, ends_at, rule_id, node_id, metric, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      [row.id, row.name, row.starts_at, row.ends_at, row.rule_id, row.node_id, row.metric, row.created_at],
    );
  }

  deleteSilence(id: string): void {
    this.db.run('DELETE FROM alert_silences WHERE id = ?', [id]);
  }

  insertEvent(row: AlertEventRow): void {
    this.db.run(
      `INSERT INTO alert_events (id, rule_id, rule_name, node_id, node_name, metric, operator, threshold, value, severity, status, message, started_at, resolved_at, notified_at, notify_error)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [row.id, row.rule_id, row.rule_name, row.node_id, row.node_name, row.metric, row.operator, row.threshold, row.value, row.severity, row.status, row.message, row.started_at, row.resolved_at, row.notified_at, row.notify_error],
    );
  }

  updateEvent(row: AlertEventRow): void {
    this.db.run(
      `UPDATE alert_events SET value = ?, status = ?, message = ?, resolved_at = ?, notified_at = ?, notify_error = ? WHERE id = ?`,
      [row.value, row.status, row.message, row.resolved_at, row.notified_at, row.notify_error, row.id],
    );
  }

  findEvent(id: string): AlertEventRow | undefined {
    return this.db.get<AlertEventRow>('SELECT * FROM alert_events WHERE id = ?', [id]);
  }

  findFiring(ruleId: string, nodeId: string): AlertEventRow | undefined {
    return this.db.get<AlertEventRow>(
      "SELECT * FROM alert_events WHERE rule_id = ? AND node_id = ? AND status = 'firing' ORDER BY started_at DESC LIMIT 1",
      [ruleId, nodeId],
    );
  }

  listEvents(filter: { limit: number; offset: number; status?: string }): { rows: AlertEventRow[]; total: number } {
    const where: string[] = [];
    const params: Array<string | number> = [];
    if (filter.status === 'firing' || filter.status === 'resolved') {
      where.push('status = ?');
      params.push(filter.status);
    }
    const clause = where.length > 0 ? `WHERE ${where.join(' AND ')}` : '';
    const total = this.db.get<{ count: number }>(`SELECT COUNT(*) AS count FROM alert_events ${clause}`, params)?.count ?? 0;
    const rows = this.db.all<AlertEventRow>(
      `SELECT * FROM alert_events ${clause} ORDER BY started_at DESC, rowid DESC LIMIT ? OFFSET ?`,
      [...params, filter.limit, filter.offset],
    );
    return { rows, total };
  }

  countActiveEvents(): number {
    return this.db.get<{ count: number }>("SELECT COUNT(*) AS count FROM alert_events WHERE status = 'firing'")?.count ?? 0;
  }

  deleteEvent(id: string): void {
    this.db.run('DELETE FROM alert_events WHERE id = ?', [id]);
  }
}
