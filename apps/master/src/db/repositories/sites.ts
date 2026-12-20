import type { SiteStatus, SiteType } from '@xekipanel/protocol';
import type { Database } from '../database.js';

export interface SiteRow {
  id: string;
  node_id: string;
  name: string;
  domains_json: string;
  site_type: SiteType;
  root: string;
  upstream: string;
  ssl: number;
  certificate_id: string | null;
  enabled: number;
  status: SiteStatus;
  last_error: string;
  created_at: number;
  updated_at: number;
}

export class SiteRepository {
  constructor(private readonly db: Database) {}

  listByNode(nodeId: string): SiteRow[] {
    return this.db.all<SiteRow>('SELECT * FROM sites WHERE node_id = ? ORDER BY created_at ASC', [nodeId]);
  }

  findById(id: string): SiteRow | undefined {
    return this.db.get<SiteRow>('SELECT * FROM sites WHERE id = ?', [id]);
  }

  findByNodeAndName(nodeId: string, name: string): SiteRow | undefined {
    return this.db.get<SiteRow>('SELECT * FROM sites WHERE node_id = ? AND name = ?', [nodeId, name]);
  }

  listByCertificate(certificateId: string): SiteRow[] {
    return this.db.all<SiteRow>('SELECT * FROM sites WHERE certificate_id = ? ORDER BY node_id, name', [certificateId]);
  }

  insert(row: SiteRow): void {
    this.db.run(
      `INSERT INTO sites
        (id, node_id, name, domains_json, site_type, root, upstream, ssl, certificate_id, enabled, status, last_error, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        row.id,
        row.node_id,
        row.name,
        row.domains_json,
        row.site_type,
        row.root,
        row.upstream,
        row.ssl,
        row.certificate_id,
        row.enabled,
        row.status,
        row.last_error,
        row.created_at,
        row.updated_at,
      ],
    );
  }

  update(row: SiteRow): void {
    this.db.run(
      `UPDATE sites SET name = ?, domains_json = ?, site_type = ?, root = ?, upstream = ?, ssl = ?, certificate_id = ?,
         enabled = ?, status = ?, last_error = ?, updated_at = ? WHERE id = ?`,
      [
        row.name,
        row.domains_json,
        row.site_type,
        row.root,
        row.upstream,
        row.ssl,
        row.certificate_id,
        row.enabled,
        row.status,
        row.last_error,
        row.updated_at,
        row.id,
      ],
    );
  }

  delete(id: string): void {
    this.db.run('DELETE FROM sites WHERE id = ?', [id]);
  }
}
