import type { Database } from '../database.js';

export interface RegistrationTokenRow {
  id: string;
  token_hash: string;
  name: string;
  group_name: string;
  region: string;
  tags_json: string;
  expires_at: number;
  used_at: number | null;
  used_by_node_id: string | null;
  created_by: string;
  created_at: number;
}

export class RegistrationTokenRepository {
  constructor(private readonly db: Database) {}

  insert(row: RegistrationTokenRow): void {
    this.db.run(
      `INSERT INTO registration_tokens
        (id, token_hash, name, group_name, region, tags_json, expires_at, created_by, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        row.id,
        row.token_hash,
        row.name,
        row.group_name,
        row.region,
        row.tags_json,
        row.expires_at,
        row.created_by,
        row.created_at,
      ],
    );
  }

  findById(id: string): RegistrationTokenRow | undefined {
    return this.db.get<RegistrationTokenRow>('SELECT * FROM registration_tokens WHERE id = ?', [id]);
  }

  findUsableByHash(tokenHash: string, now: number): RegistrationTokenRow | undefined {
    return this.db.get<RegistrationTokenRow>(
      'SELECT * FROM registration_tokens WHERE token_hash = ? AND used_at IS NULL AND expires_at > ?',
      [tokenHash, now],
    );
  }

  consume(id: string, nodeId: string, now: number): boolean {
    const result = this.db.run(
      `UPDATE registration_tokens SET used_at = ?, used_by_node_id = ?
       WHERE id = ? AND used_at IS NULL AND expires_at > ?`,
      [now, nodeId, id, now],
    );
    return result.changes === 1;
  }
}
