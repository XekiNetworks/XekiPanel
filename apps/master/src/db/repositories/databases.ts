import type { DatabaseEngine, DatabaseKind } from '@xekipanel/protocol';
import type { Database } from '../database.js';

export interface DatabaseInstanceRow {
  id: string;
  node_id: string;
  name: string;
  engine: DatabaseEngine;
  kind: DatabaseKind;
  host: string;
  port: number;
  username: string;
  password: string;
  database: string;
  container_id: string | null;
  container_name: string | null;
  created_at: number;
  updated_at: number;
}

export class DatabaseInstanceRepository {
  constructor(private readonly db: Database) {}

  listByNode(nodeId: string): DatabaseInstanceRow[] {
    return this.db.all<DatabaseInstanceRow>('SELECT * FROM database_instances WHERE node_id = ? ORDER BY created_at ASC', [nodeId]);
  }

  findById(id: string): DatabaseInstanceRow | undefined {
    return this.db.get<DatabaseInstanceRow>('SELECT * FROM database_instances WHERE id = ?', [id]);
  }

  findByNodeAndName(nodeId: string, name: string): DatabaseInstanceRow | undefined {
    return this.db.get<DatabaseInstanceRow>('SELECT * FROM database_instances WHERE node_id = ? AND name = ?', [nodeId, name]);
  }

  insert(row: DatabaseInstanceRow): void {
    this.db.run(
      `INSERT INTO database_instances
        (id, node_id, name, engine, kind, host, port, username, password, database, container_id, container_name, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        row.id,
        row.node_id,
        row.name,
        row.engine,
        row.kind,
        row.host,
        row.port,
        row.username,
        row.password,
        row.database,
        row.container_id,
        row.container_name,
        row.created_at,
        row.updated_at,
      ],
    );
  }

  updateContainer(row: DatabaseInstanceRow): void {
    this.db.run('UPDATE database_instances SET container_id = ?, container_name = ?, updated_at = ? WHERE id = ?', [
      row.container_id,
      row.container_name,
      row.updated_at,
      row.id,
    ]);
  }

  delete(id: string): void {
    this.db.run('DELETE FROM database_instances WHERE id = ?', [id]);
  }
}
