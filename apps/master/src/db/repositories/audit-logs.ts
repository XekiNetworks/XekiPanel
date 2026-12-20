import type { Database } from '../database.js';

export interface AuditLogRow {
  id: string;
  user_id: string;
  username: string;
  role: string;
  action: string;
  method: string;
  path: string;
  status_code: number;
  ip: string;
  node_id: string | null;
  created_at: number;
}

export interface AuditLogFilter {
  limit: number;
  offset: number;
  username?: string;
  method?: string;
  nodeId?: string;
}

export class AuditLogRepository {
  constructor(private readonly db: Database) {}

  insert(row: AuditLogRow): void {
    this.db.run(
      `INSERT INTO audit_logs (id, user_id, username, role, action, method, path, status_code, ip, node_id, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [row.id, row.user_id, row.username, row.role, row.action, row.method, row.path, row.status_code, row.ip, row.node_id, row.created_at],
    );
  }

  list(filter: AuditLogFilter): { rows: AuditLogRow[]; total: number } {
    const where: string[] = [];
    const params: Array<string | number> = [];
    if (filter.username) {
      where.push('username = ?');
      params.push(filter.username);
    }
    if (filter.method) {
      where.push('method = ?');
      params.push(filter.method.toUpperCase());
    }
    if (filter.nodeId) {
      where.push('node_id = ?');
      params.push(filter.nodeId);
    }
    const clause = where.length > 0 ? `WHERE ${where.join(' AND ')}` : '';
    const total = this.db.get<{ count: number }>(`SELECT COUNT(*) AS count FROM audit_logs ${clause}`, params)?.count ?? 0;
    const rows = this.db.all<AuditLogRow>(
      `SELECT * FROM audit_logs ${clause} ORDER BY created_at DESC, rowid DESC LIMIT ? OFFSET ?`,
      [...params, filter.limit, filter.offset],
    );
    return { rows, total };
  }
}
