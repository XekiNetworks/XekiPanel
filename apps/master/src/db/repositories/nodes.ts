import type { NodeStatus, SystemInfo } from '@xekipanel/protocol';
import type { Database } from '../database.js';

export interface NodeRow {
  id: string;
  name: string;
  hostname: string;
  group_name: string;
  region: string;
  tags_json: string;
  secret_hash: string;
  system_info_json: string | null;
  status: NodeStatus;
  agent_version: string | null;
  last_seen_at: number | null;
  connected_at: number | null;
  created_at: number;
  updated_at: number;
}

export interface NewNodeRow {
  id: string;
  name: string;
  hostname: string;
  groupName: string;
  region: string;
  tags: string[];
  secretHash: string;
  systemInfo: SystemInfo;
  agentVersion: string;
  now: number;
}

export interface NodeMetadataPatch {
  name?: string;
  groupName?: string;
  region?: string;
  tags?: string[];
}

export class NodeRepository {
  constructor(private readonly db: Database) {}

  list(): NodeRow[] {
    return this.db.all<NodeRow>('SELECT * FROM nodes ORDER BY created_at ASC, name ASC');
  }

  findById(id: string): NodeRow | undefined {
    return this.db.get<NodeRow>('SELECT * FROM nodes WHERE id = ?', [id]);
  }

  insert(input: NewNodeRow): void {
    this.db.run(
      `INSERT INTO nodes
        (id, name, hostname, group_name, region, tags_json, secret_hash, system_info_json,
         status, agent_version, last_seen_at, connected_at, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'offline', ?, NULL, NULL, ?, ?)`,
      [
        input.id,
        input.name,
        input.hostname,
        input.groupName,
        input.region,
        JSON.stringify(input.tags),
        input.secretHash,
        JSON.stringify(input.systemInfo),
        input.agentVersion,
        input.now,
        input.now,
      ],
    );
  }

  markOnline(id: string, at: number, agentVersion: string | null, systemInfoJson: string | null): void {
    this.db.run(
      `UPDATE nodes
       SET status = 'online', connected_at = ?, last_seen_at = ?, updated_at = ?,
           agent_version = COALESCE(?, agent_version),
           system_info_json = COALESCE(?, system_info_json)
       WHERE id = ?`,
      [at, at, at, agentVersion, systemInfoJson, id],
    );
  }

  markOffline(id: string, at: number): void {
    this.db.run(
      `UPDATE nodes SET status = 'offline', connected_at = NULL, last_seen_at = ?, updated_at = ? WHERE id = ?`,
      [at, at, id],
    );
  }

  markAllOffline(at: number): void {
    this.db.run(
      `UPDATE nodes
       SET status = 'offline', connected_at = NULL,
           last_seen_at = COALESCE(connected_at, last_seen_at, ?), updated_at = ?
       WHERE status = 'online'`,
      [at, at],
    );
  }

  touch(id: string, at: number, agentVersion: string | null, systemInfoJson: string | null): void {
    this.db.run(
      `UPDATE nodes
       SET last_seen_at = ?, updated_at = ?,
           agent_version = COALESCE(?, agent_version),
           system_info_json = COALESCE(?, system_info_json)
       WHERE id = ?`,
      [at, at, agentVersion, systemInfoJson, id],
    );
  }

  updateMetadata(id: string, patch: NodeMetadataPatch, at: number): void {
    const sets: string[] = [];
    const params: Array<string | number> = [];
    if (patch.name !== undefined) {
      sets.push('name = ?');
      params.push(patch.name);
    }
    if (patch.groupName !== undefined) {
      sets.push('group_name = ?');
      params.push(patch.groupName);
    }
    if (patch.region !== undefined) {
      sets.push('region = ?');
      params.push(patch.region);
    }
    if (patch.tags !== undefined) {
      sets.push('tags_json = ?');
      params.push(JSON.stringify(patch.tags));
    }
    if (sets.length === 0) return;
    sets.push('updated_at = ?');
    params.push(at, id);
    this.db.run(`UPDATE nodes SET ${sets.join(', ')} WHERE id = ?`, params);
  }

  delete(id: string): void {
    this.db.run('DELETE FROM nodes WHERE id = ?', [id]);
  }
}
