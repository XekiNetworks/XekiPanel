import { randomUUID } from 'node:crypto';
import type { UserRole } from '@xekipanel/protocol';
import type { Database } from '../database.js';

export interface UserRow {
  id: string;
  username: string;
  password_hash: string;
  role: UserRole;
  totp_secret: string;
  totp_enabled: number;
  created_at: number;
  updated_at: number;
}

export class UserRepository {
  constructor(private readonly db: Database) {}

  findByUsername(username: string): UserRow | undefined {
    return this.db.get<UserRow>('SELECT * FROM users WHERE username = ?', [username]);
  }

  findById(id: string): UserRow | undefined {
    return this.db.get<UserRow>('SELECT * FROM users WHERE id = ?', [id]);
  }

  list(): UserRow[] {
    return this.db.all<UserRow>('SELECT * FROM users ORDER BY created_at ASC');
  }

  count(): number {
    return this.db.get<{ count: number }>('SELECT COUNT(*) AS count FROM users')?.count ?? 0;
  }

  countAdmins(): number {
    return this.db.get<{ count: number }>("SELECT COUNT(*) AS count FROM users WHERE role = 'admin'")?.count ?? 0;
  }

  create(username: string, passwordHash: string, role: UserRole = 'admin'): UserRow {
    const now = Date.now();
    const row: UserRow = {
      id: randomUUID(),
      username,
      password_hash: passwordHash,
      role,
      totp_secret: '',
      totp_enabled: 0,
      created_at: now,
      updated_at: now,
    };
    this.db.run(
      'INSERT INTO users (id, username, password_hash, role, totp_secret, totp_enabled, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      [row.id, row.username, row.password_hash, row.role, row.totp_secret, row.totp_enabled, row.created_at, row.updated_at],
    );
    return row;
  }

  updatePassword(id: string, passwordHash: string): void {
    this.db.run('UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?', [passwordHash, Date.now(), id]);
  }

  updateRole(id: string, role: UserRole): void {
    this.db.run('UPDATE users SET role = ?, updated_at = ? WHERE id = ?', [role, Date.now(), id]);
  }

  updateTotp(id: string, secret: string, enabled: boolean): void {
    this.db.run('UPDATE users SET totp_secret = ?, totp_enabled = ?, updated_at = ? WHERE id = ?', [
      secret,
      enabled ? 1 : 0,
      Date.now(),
      id,
    ]);
  }

  delete(id: string): void {
    this.db.run('DELETE FROM users WHERE id = ?', [id]);
  }
}
