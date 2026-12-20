import { randomUUID } from 'node:crypto';
import type { AuditLog, AuditLogQuery } from '@xekipanel/protocol';
import type { AuditLogRepository, AuditLogRow } from '../db/repositories/audit-logs.js';

function rowToView(row: AuditLogRow): AuditLog {
  return {
    id: row.id,
    userId: row.user_id,
    username: row.username,
    role: row.role,
    action: row.action,
    method: row.method,
    path: row.path,
    statusCode: row.status_code,
    ip: row.ip,
    nodeId: row.node_id,
    createdAt: row.created_at,
  };
}

export interface AuditRecordInput {
  userId: string;
  username: string;
  role: string;
  action: string;
  method: string;
  path: string;
  statusCode: number;
  ip: string;
  nodeId?: string | null;
}

export class AuditService {
  constructor(private readonly logs: AuditLogRepository) {}

  record(input: AuditRecordInput): void {
    try {
      this.logs.insert({
        id: randomUUID(),
        user_id: input.userId,
        username: input.username,
        role: input.role,
        action: input.action.slice(0, 200),
        method: input.method.toUpperCase().slice(0, 16),
        path: input.path.slice(0, 600),
        status_code: input.statusCode,
        ip: input.ip.slice(0, 80),
        node_id: input.nodeId ?? null,
        created_at: Date.now(),
      });
    } catch {
      // Audit failures must never break the original request.
    }
  }

  list(query: AuditLogQuery): { logs: AuditLog[]; total: number } {
    const result = this.logs.list({
      limit: query.limit,
      offset: query.offset,
      username: query.username || undefined,
      method: query.method || undefined,
      nodeId: query.nodeId || undefined,
    });
    return { logs: result.rows.map(rowToView), total: result.total };
  }
}
