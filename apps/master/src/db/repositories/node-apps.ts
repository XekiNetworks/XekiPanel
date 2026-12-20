import type { Database } from '../database.js';

export interface NodeAppRow {
  id: string;
  node_id: string;
  app_id: string;
  app_name: string;
  category: string;
  project_name: string;
  params_json: string;
  created_at: number;
  updated_at: number;
}

export class NodeAppRepository {
  constructor(private readonly db: Database) {}

  listByNode(nodeId: string): NodeAppRow[] {
    return this.db.all<NodeAppRow>('SELECT * FROM node_apps WHERE node_id = ? ORDER BY created_at DESC', [nodeId]);
  }

  findById(id: string): NodeAppRow | undefined {
    return this.db.get<NodeAppRow>('SELECT * FROM node_apps WHERE id = ?', [id]);
  }

  findByNodeAndProject(nodeId: string, projectName: string): NodeAppRow | undefined {
    return this.db.get<NodeAppRow>('SELECT * FROM node_apps WHERE node_id = ? AND project_name = ?', [nodeId, projectName]);
  }

  insert(row: NodeAppRow): void {
    this.db.run(
      `INSERT INTO node_apps (id, node_id, app_id, app_name, category, project_name, params_json, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [row.id, row.node_id, row.app_id, row.app_name, row.category, row.project_name, row.params_json, row.created_at, row.updated_at],
    );
  }

  delete(id: string): void {
    this.db.run('DELETE FROM node_apps WHERE id = ?', [id]);
  }
}
