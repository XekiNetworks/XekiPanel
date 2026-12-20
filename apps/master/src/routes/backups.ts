import type { FastifyInstance } from 'fastify';
import {
  BackupRepositoryInputSchema,
  CreateBackupRequestSchema,
} from '@xekipanel/protocol';
import type { BackupService } from '../services/backup-service.js';
import { parseWith } from './util.js';

export function registerBackupRoutes(app: FastifyInstance, deps: { backups: BackupService }): void {
  const { backups } = deps;

  app.get('/api/backup-repositories', { preHandler: app.authenticate }, async () => ({
    repositories: backups.listRepositories(),
  }));

  app.post('/api/backup-repositories', { preHandler: app.authenticate }, async (request) => {
    const input = parseWith(BackupRepositoryInputSchema, request.body ?? {}, '备份存储库参数无效');
    return { repository: backups.createRepository(input) };
  });

  app.put<{ Params: { repoId: string } }>(
    '/api/backup-repositories/:repoId',
    { preHandler: app.authenticate },
    async (request) => {
      const input = parseWith(BackupRepositoryInputSchema, request.body ?? {}, '备份存储库参数无效');
      return { repository: backups.updateRepository(request.params.repoId, input) };
    },
  );

  app.delete<{ Params: { repoId: string } }>(
    '/api/backup-repositories/:repoId',
    { preHandler: app.authenticate },
    async (request) => {
      backups.deleteRepository(request.params.repoId);
      return { ok: true };
    },
  );

  app.post<{ Params: { repoId: string } }>(
    '/api/backup-repositories/:repoId/test',
    { preHandler: app.authenticate },
    async (request) => backups.testRepository(request.params.repoId),
  );

  app.get<{ Params: { repoId: string } }>(
    '/api/backup-repositories/:repoId/records',
    { preHandler: app.authenticate },
    async (request) => ({ records: backups.listRecords(request.params.repoId) }),
  );

  app.post('/api/backups', { preHandler: app.authenticate }, async (request) => {
    const input = parseWith(CreateBackupRequestSchema, request.body ?? {}, '备份参数无效');
    return { record: await backups.createBackup(input, request.authUser!.username) };
  });

  app.delete<{ Params: { backupId: string } }>(
    '/api/backups/:backupId',
    { preHandler: app.authenticate },
    async (request) => {
      await backups.deleteRecord(request.params.backupId);
      return { ok: true };
    },
  );

  app.get<{ Params: { backupId: string } }>(
    '/api/backups/:backupId/download',
    { preHandler: app.authenticate },
    async (request, reply) => {
      const { record, body } = await backups.openDownload(request.params.backupId);
      const encodedName = encodeURIComponent(record.name);
      reply.hijack();
      const raw = reply.raw;
      raw.writeHead(200, {
        'Content-Type': 'application/gzip',
        'Content-Length': String(record.size),
        'Content-Disposition': `attachment; filename="backup.tar.gz"; filename*=UTF-8''${encodedName}`,
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
      });
      const destroyBody = () => {
        const destroy = (body as unknown as { destroy?: () => void }).destroy;
        if (typeof destroy === 'function') destroy.call(body);
      };
      raw.on('close', () => {
        if (!raw.writableEnded) destroyBody();
      });
      body.on('error', (error) => raw.destroy(error instanceof Error ? error : new Error('download failed')));
      body.pipe(raw);
    },
  );
}
