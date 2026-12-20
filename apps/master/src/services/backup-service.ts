import { randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';
import {
  DeleteObjectCommand,
  GetObjectCommand,
  HeadBucketCommand,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { z } from 'zod';
import type {
  BackupRecord,
  BackupRepository,
  BackupRepositoryInput,
  BackupRepositoryTest,
  CreateBackupRequest,
} from '@xekipanel/protocol';
import type {
  BackupRecordRow,
  BackupRepository as BackupRepositoryStore,
  BackupRepositoryRow,
} from '../db/repositories/backups.js';
import { AppError, isAppError } from '../errors.js';
import type { AgentGateway } from '../realtime/agent-gateway.js';
import type { NodeService } from './node-service.js';

const ARCHIVE_CHUNK_SIZE = 512 * 1024;

const ArchiveArtifactSchema = z.object({
  id: z.string(),
  name: z.string(),
  size: z.number().int().nonnegative(),
});

const ArchiveChunkSchema = z.object({
  data: z.string(),
  eof: z.boolean(),
  size: z.number().int().nonnegative(),
});

function errorText(error: unknown, fallback: string): string {
  if (isAppError(error)) return error.message;
  if (error instanceof Error) {
    const name = error.name;
    if (name === 'NoSuchKey' || name === 'NotFound') return '对象存储中不存在该备份';
    return error.message;
  }
  return fallback;
}

export class BackupService {
  constructor(
    private readonly deps: {
      repositories: BackupRepositoryStore;
      nodes: NodeService;
      agents: AgentGateway;
    },
  ) {}

  private rowToView(row: BackupRepositoryRow): BackupRepository {
    return {
      id: row.id,
      name: row.name,
      endpoint: row.endpoint,
      region: row.region,
      bucket: row.bucket,
      prefix: row.prefix,
      accessKeyId: row.access_key_id,
      forcePathStyle: row.force_path_style === 1,
      hasSecretKey: row.secret_key.length > 0,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  private recordView(row: BackupRecordRow): BackupRecord {
    return {
      id: row.id,
      repositoryId: row.repository_id,
      name: row.name,
      nodeId: row.node_id,
      nodeName: row.node_name,
      sourcePath: row.source_path,
      objectKey: row.object_key,
      size: row.size,
      createdAt: row.created_at,
    };
  }

  private normalizePrefix(raw: string): string {
    const trimmed = raw.trim().replace(/^\/+|\/+$/g, '');
    if (!trimmed) return '';
    if (trimmed.split('/').some((part) => part === '..' || part === '.' || part === '')) {
      throw new AppError(400, 'invalid_params', '对象前缀格式无效');
    }
    if (!/^[A-Za-z0-9._/-]+$/.test(trimmed)) throw new AppError(400, 'invalid_params', '对象前缀仅允许字母、数字、点、下划线、短横线和斜杠');
    return trimmed;
  }

  private clientFor(row: Pick<BackupRepositoryRow, 'endpoint' | 'region' | 'access_key_id' | 'secret_key' | 'force_path_style'>): S3Client {
    return new S3Client({
      endpoint: row.endpoint,
      region: row.region,
      forcePathStyle: row.force_path_style === 1,
      credentials: { accessKeyId: row.access_key_id, secretAccessKey: row.secret_key },
      maxAttempts: 2,
      // Some S3-compatible gateways reject AWS chunked checksum trailers; only send checksums when an operation requires them.
      requestChecksumCalculation: 'WHEN_REQUIRED',
      responseChecksumValidation: 'WHEN_REQUIRED',
      requestHandler: { connectionTimeout: 8_000, requestTimeout: 30_000 },
    });
  }

  listRepositories(): BackupRepository[] {
    return this.deps.repositories.listRepositories().map((row) => this.rowToView(row));
  }

  getRepositoryRow(id: string): BackupRepositoryRow {
    const row = this.deps.repositories.findRepository(id);
    if (!row) throw new AppError(404, 'not_found', '备份存储库不存在');
    return row;
  }

  createRepository(input: BackupRepositoryInput): BackupRepository {
    if (!input.secretKey) throw new AppError(400, 'invalid_params', '请填写 Secret Access Key');
    const now = Date.now();
    const row: BackupRepositoryRow = {
      id: randomUUID(),
      name: input.name.trim(),
      endpoint: input.endpoint.replace(/\/+$/, ''),
      region: input.region,
      bucket: input.bucket,
      prefix: this.normalizePrefix(input.prefix ?? ''),
      access_key_id: input.accessKeyId,
      secret_key: input.secretKey,
      force_path_style: (input.forcePathStyle ?? true) ? 1 : 0,
      created_at: now,
      updated_at: now,
    };
    this.deps.repositories.insertRepository(row);
    return this.rowToView(row);
  }

  updateRepository(id: string, input: BackupRepositoryInput): BackupRepository {
    const row = this.getRepositoryRow(id);
    row.name = input.name.trim();
    row.endpoint = input.endpoint.replace(/\/+$/, '');
    row.region = input.region;
    row.bucket = input.bucket;
    row.prefix = this.normalizePrefix(input.prefix ?? '');
    row.access_key_id = input.accessKeyId;
    if (input.secretKey) row.secret_key = input.secretKey;
    row.force_path_style = (input.forcePathStyle ?? true) ? 1 : 0;
    row.updated_at = Date.now();
    this.deps.repositories.updateRepository(row);
    return this.rowToView(row);
  }

  deleteRepository(id: string): void {
    this.getRepositoryRow(id);
    this.deps.repositories.deleteRepository(id);
  }

  async testRepository(id: string): Promise<BackupRepositoryTest> {
    const row = this.getRepositoryRow(id);
    const client = this.clientFor(row);
    try {
      await client.send(new HeadBucketCommand({ Bucket: row.bucket }));
      return { ok: true, output: `已连接 ${row.bucket}` };
    } catch (error) {
      throw new AppError(422, 's3_error', `对象存储连接失败: ${errorText(error, '未知错误')}`);
    } finally {
      client.destroy();
    }
  }

  listRecords(repositoryId: string): BackupRecord[] {
    this.getRepositoryRow(repositoryId);
    return this.deps.repositories.listRecords(repositoryId).map((row) => this.recordView(row));
  }

  private buildObjectKey(prefix: string, nodeId: string, name: string, now: number): string {
    const stamp = new Date(now).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
    const key = `${nodeId}/${stamp}-${name}`;
    return prefix ? `${prefix}/${key}` : key;
  }

  async createBackup(input: CreateBackupRequest, username: string): Promise<BackupRecord> {
    const repository = this.getRepositoryRow(input.repositoryId);
    const node = this.deps.nodes.getNode(input.nodeId);
    let archive: z.infer<typeof ArchiveArtifactSchema>;
    try {
      const raw = await this.deps.agents.call(
        node.id,
        'files.backup.create',
        { path: input.path, name: input.name ?? '' },
        10 * 60 * 1000,
      );
      const parsed = ArchiveArtifactSchema.safeParse(raw);
      if (!parsed.success) throw new AppError(502, 'invalid_agent_response', '节点返回了无效的归档结果');
      archive = parsed.data;
    } catch (error) {
      if (isAppError(error)) throw error;
      throw new AppError(422, 'backup_failed', `节点归档失败: ${errorText(error, '未知错误')}`);
    }
    const now = Date.now();
    const objectKey = this.buildObjectKey(repository.prefix, node.id, archive.name, now);
    const client = this.clientFor(repository);
    let bytesSent = 0;
    const nodeId = node.id;
    const archiveId = archive.id;
    const agents = this.deps.agents;
    const stream = Readable.from(
      (async function* () {
        let offset = 0;
        for (;;) {
          const raw = await agents.call(
            nodeId,
            'files.backup.chunk',
            { id: archiveId, offset, length: ARCHIVE_CHUNK_SIZE },
            60_000,
          );
          const parsed = ArchiveChunkSchema.safeParse(raw);
          if (!parsed.success) throw new AppError(502, 'invalid_agent_response', '节点返回了无效的归档分片');
          const buffer = Buffer.from(parsed.data.data, 'base64');
          if (buffer.length > 0) {
            offset += buffer.length;
            bytesSent += buffer.length;
            yield buffer;
          }
          if (parsed.data.eof || buffer.length === 0) break;
        }
      })(),
    );
    try {
      try {
        await client.send(
          new PutObjectCommand({
            Bucket: repository.bucket,
            Key: objectKey,
            Body: stream,
            ContentLength: archive.size,
            ContentType: 'application/gzip',
          }),
        );
      } catch (error) {
        throw new AppError(422, 'backup_failed', `上传备份失败: ${errorText(error, '未知错误')}`);
      }
      const record: BackupRecordRow = {
        id: randomUUID(),
        repository_id: repository.id,
        name: archive.name,
        node_id: node.id,
        node_name: node.name,
        source_path: input.path,
        object_key: objectKey,
        size: bytesSent || archive.size,
        created_by: username,
        created_at: now,
      };
      this.deps.repositories.insertRecord(record);
      return this.recordView(record);
    } finally {
      client.destroy();
      await this.deps.agents.call(nodeId, 'files.backup.delete', { id: archiveId }, 15_000).catch(() => undefined);
    }
  }

  async deleteRecord(id: string): Promise<void> {
    const record = this.deps.repositories.findRecord(id);
    if (!record) throw new AppError(404, 'not_found', '备份不存在');
    const repository = this.getRepositoryRow(record.repository_id);
    const client = this.clientFor(repository);
    try {
      await client.send(new DeleteObjectCommand({ Bucket: repository.bucket, Key: record.object_key }));
    } catch (error) {
      throw new AppError(422, 's3_error', `删除对象存储文件失败: ${errorText(error, '未知错误')}`);
    } finally {
      client.destroy();
    }
    this.deps.repositories.deleteRecord(id);
  }

  async openDownload(id: string): Promise<{ record: BackupRecordRow; body: NodeJS.ReadableStream }> {
    const record = this.deps.repositories.findRecord(id);
    if (!record) throw new AppError(404, 'not_found', '备份不存在');
    const repository = this.getRepositoryRow(record.repository_id);
    const client = this.clientFor(repository);
    try {
      const response = await client.send(new GetObjectCommand({ Bucket: repository.bucket, Key: record.object_key }));
      const body = response.Body as unknown as NodeJS.ReadableStream | undefined;
      if (!body) throw new Error('empty body');
      const originalDestroy = client.destroy.bind(client);
      body.once('close', () => originalDestroy());
      body.once('end', () => originalDestroy());
      return { record, body };
    } catch (error) {
      client.destroy();
      throw new AppError(422, 's3_error', `下载备份失败: ${errorText(error, '未知错误')}`);
    }
  }
}
