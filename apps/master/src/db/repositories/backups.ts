import type { Database } from '../database.js';

export interface BackupRepositoryRow {
  id: string;
  name: string;
  endpoint: string;
  region: string;
  bucket: string;
  prefix: string;
  access_key_id: string;
  secret_key: string;
  force_path_style: number;
  created_at: number;
  updated_at: number;
}

export interface BackupRecordRow {
  id: string;
  repository_id: string;
  name: string;
  node_id: string;
  node_name: string;
  source_path: string;
  object_key: string;
  size: number;
  created_by: string;
  created_at: number;
}

export class BackupRepository {
  constructor(private readonly db: Database) {}

  listRepositories(): BackupRepositoryRow[] {
    return this.db.all<BackupRepositoryRow>('SELECT * FROM backup_repositories ORDER BY created_at ASC');
  }

  findRepository(id: string): BackupRepositoryRow | undefined {
    return this.db.get<BackupRepositoryRow>('SELECT * FROM backup_repositories WHERE id = ?', [id]);
  }

  insertRepository(row: BackupRepositoryRow): void {
    this.db.run(
      `INSERT INTO backup_repositories (id, name, endpoint, region, bucket, prefix, access_key_id, secret_key, force_path_style, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [row.id, row.name, row.endpoint, row.region, row.bucket, row.prefix, row.access_key_id, row.secret_key, row.force_path_style, row.created_at, row.updated_at],
    );
  }

  updateRepository(row: BackupRepositoryRow): void {
    this.db.run(
      `UPDATE backup_repositories SET name = ?, endpoint = ?, region = ?, bucket = ?, prefix = ?, access_key_id = ?, secret_key = ?, force_path_style = ?, updated_at = ? WHERE id = ?`,
      [row.name, row.endpoint, row.region, row.bucket, row.prefix, row.access_key_id, row.secret_key, row.force_path_style, row.updated_at, row.id],
    );
  }

  deleteRepository(id: string): void {
    this.db.run('DELETE FROM backup_repositories WHERE id = ?', [id]);
  }

  listRecords(repositoryId: string): BackupRecordRow[] {
    return this.db.all<BackupRecordRow>('SELECT * FROM backup_records WHERE repository_id = ? ORDER BY created_at DESC', [repositoryId]);
  }

  findRecord(id: string): BackupRecordRow | undefined {
    return this.db.get<BackupRecordRow>('SELECT * FROM backup_records WHERE id = ?', [id]);
  }

  insertRecord(row: BackupRecordRow): void {
    this.db.run(
      `INSERT INTO backup_records (id, repository_id, name, node_id, node_name, source_path, object_key, size, created_by, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [row.id, row.repository_id, row.name, row.node_id, row.node_name, row.source_path, row.object_key, row.size, row.created_by, row.created_at],
    );
  }

  deleteRecord(id: string): void {
    this.db.run('DELETE FROM backup_records WHERE id = ?', [id]);
  }
}
