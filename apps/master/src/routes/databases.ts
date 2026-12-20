import { once } from 'node:events';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import {
  CreateDatabaseBackupRequestSchema,
  CreateDatabaseRequestSchema,
  CreateDatabaseUserRequestSchema,
  CreateDockerDatabaseRequestSchema,
  CreateExternalDatabaseRequestSchema,
  DropDatabaseUserRequestSchema,
  SetDatabaseUserPasswordRequestSchema,
} from '@xekipanel/protocol';
import { AppError } from '../errors.js';
import type { JwtUserPayload } from '../realtime/client-gateway.js';
import type { AuthService } from '../services/auth-service.js';
import type { DatabaseService } from '../services/database-service.js';
import { parseQuery, parseWith } from './util.js';

const BACKUP_CHUNK_SIZE = 512 * 1024;
const BackupNameSchema = z.string().regex(/^[0-9]{8}-[0-9]{6}-[A-Za-z0-9_]+(-[0-9]+)?\.sql\.gz$/, '备份文件名无效');
const ActionSchema = z.object({ action: z.enum(['start', 'stop', 'restart']) });
const RemoveVolumeQuerySchema = z.object({
  removeVolume: z.enum(['true', 'false']).optional().default('false'),
});

export function registerDatabaseRoutes(
  app: FastifyInstance,
  deps: { databases: DatabaseService; authService: AuthService },
): void {
  const { databases, authService } = deps;

  app.get<{ Params: { nodeId: string } }>(
    '/api/nodes/:nodeId/databases',
    { preHandler: app.authenticate },
    async (request) => ({ instances: databases.listInstances(request.params.nodeId) }),
  );

  app.post<{ Params: { nodeId: string } }>(
    '/api/nodes/:nodeId/databases/docker',
    { preHandler: app.authenticate },
    async (request) => {
      const input = parseWith(CreateDockerDatabaseRequestSchema, request.body ?? {}, '数据库实例参数无效');
      return { instance: await databases.createDockerInstance(request.params.nodeId, input) };
    },
  );

  app.post<{ Params: { nodeId: string } }>(
    '/api/nodes/:nodeId/databases/external',
    { preHandler: app.authenticate },
    async (request) => {
      const input = parseWith(CreateExternalDatabaseRequestSchema, request.body ?? {}, '数据库连接参数无效');
      return { instance: await databases.createExternalInstance(request.params.nodeId, input) };
    },
  );

  app.delete<{ Params: { instanceId: string } }>(
    '/api/databases/:instanceId',
    { preHandler: app.authenticate },
    async (request) => {
      const query = parseQuery(RemoveVolumeQuerySchema, request.query, '查询参数无效');
      await databases.deleteInstance(request.params.instanceId, query.removeVolume === 'true');
      return { ok: true };
    },
  );

  app.post<{ Params: { instanceId: string } }>(
    '/api/databases/:instanceId/test',
    { preHandler: app.authenticate },
    async (request) => databases.testInstance(request.params.instanceId),
  );

  app.post<{ Params: { instanceId: string } }>(
    '/api/databases/:instanceId/action',
    { preHandler: app.authenticate },
    async (request) => {
      const input = parseWith(ActionSchema, request.body ?? {}, '实例操作参数无效');
      return databases.instanceAction(request.params.instanceId, input.action);
    },
  );

  app.get<{ Params: { instanceId: string } }>(
    '/api/databases/:instanceId/databases',
    { preHandler: app.authenticate },
    async (request) => databases.listDatabases(request.params.instanceId),
  );

  app.post<{ Params: { instanceId: string } }>(
    '/api/databases/:instanceId/databases',
    { preHandler: app.authenticate },
    async (request) => {
      const input = parseWith(CreateDatabaseRequestSchema, request.body ?? {}, '数据库参数无效');
      return databases.createDatabase(request.params.instanceId, input.name);
    },
  );

  app.post<{ Params: { instanceId: string } }>(
    '/api/databases/:instanceId/databases/drop',
    { preHandler: app.authenticate },
    async (request) => {
      const input = parseWith(CreateDatabaseRequestSchema, request.body ?? {}, '数据库参数无效');
      return databases.dropDatabase(request.params.instanceId, input.name);
    },
  );

  app.get<{ Params: { instanceId: string } }>(
    '/api/databases/:instanceId/users',
    { preHandler: app.authenticate },
    async (request) => databases.listUsers(request.params.instanceId),
  );

  app.post<{ Params: { instanceId: string } }>(
    '/api/databases/:instanceId/users',
    { preHandler: app.authenticate },
    async (request) => {
      const input = parseWith(CreateDatabaseUserRequestSchema, request.body ?? {}, '用户参数无效');
      return databases.createUser(request.params.instanceId, input);
    },
  );

  app.post<{ Params: { instanceId: string } }>(
    '/api/databases/:instanceId/users/password',
    { preHandler: app.authenticate },
    async (request) => {
      const input = parseWith(SetDatabaseUserPasswordRequestSchema, request.body ?? {}, '用户参数无效');
      return databases.setUserPassword(request.params.instanceId, input);
    },
  );

  app.post<{ Params: { instanceId: string } }>(
    '/api/databases/:instanceId/users/drop',
    { preHandler: app.authenticate },
    async (request) => {
      const input = parseWith(DropDatabaseUserRequestSchema, request.body ?? {}, '用户参数无效');
      return databases.dropUser(request.params.instanceId, input);
    },
  );

  app.get<{ Params: { instanceId: string } }>(
    '/api/databases/:instanceId/backups',
    { preHandler: app.authenticate },
    async (request) => databases.listBackups(request.params.instanceId),
  );

  app.post<{ Params: { instanceId: string } }>(
    '/api/databases/:instanceId/backups',
    { preHandler: app.authenticate },
    async (request) => {
      const input = parseWith(CreateDatabaseBackupRequestSchema, request.body ?? {}, '备份参数无效');
      return { backup: await databases.createBackup(request.params.instanceId, input.database) };
    },
  );

  app.delete<{ Params: { instanceId: string; name: string } }>(
    '/api/databases/:instanceId/backups/:name',
    { preHandler: app.authenticate },
    async (request) => {
      const name = parseWith(BackupNameSchema, request.params.name, '备份文件名无效');
      await databases.deleteBackup(request.params.instanceId, name);
      return { ok: true };
    },
  );

  app.post<{ Params: { instanceId: string; name: string } }>(
    '/api/databases/:instanceId/backups/:name/download-ticket',
    { preHandler: app.authenticate },
    async (request) => {
      const name = parseWith(BackupNameSchema, request.params.name, '备份文件名无效');
      const list = await databases.listBackups(request.params.instanceId);
      if (!list.items.some((item) => item.name === name)) throw new AppError(404, 'not_found', '备份文件不存在');
      const user = request.authUser!;
      const ticket = app.jwt.sign(
        {
          sub: user.id,
          username: user.username,
          role: user.role,
          typ: 'download',
          purpose: 'db-backup',
          databaseId: request.params.instanceId,
          backupName: name,
        },
        { expiresIn: 120 },
      );
      return { ticket, url: `/api/db-backups/download?ticket=${encodeURIComponent(ticket)}` };
    },
  );

  app.get('/api/db-backups/download', async (request: FastifyRequest, reply: FastifyReply) => {
    const query = parseQuery(z.object({ ticket: z.string().min(16).max(4096) }), request.query, '下载凭证无效');
    let payload: JwtUserPayload;
    try {
      payload = app.jwt.verify<JwtUserPayload>(query.ticket);
    } catch {
      throw new AppError(401, 'invalid_ticket', '下载凭证无效或已过期');
    }
    if (
      payload.typ !== 'download' ||
      payload.purpose !== 'db-backup' ||
      typeof payload.databaseId !== 'string' ||
      typeof payload.backupName !== 'string'
    ) {
      throw new AppError(401, 'invalid_ticket', '下载凭证无效或已过期');
    }
    if (!authService.findUser(payload.sub)) throw new AppError(401, 'invalid_ticket', '下载凭证无效或已过期');
    const databaseId = payload.databaseId;
    const backupName = parseWith(BackupNameSchema, payload.backupName, '备份文件名无效');
    const first = await databases.readBackupChunk(databaseId, backupName, 0, BACKUP_CHUNK_SIZE);
    const total = first.size;
    const encodedName = encodeURIComponent(backupName);

    reply.hijack();
    const raw = reply.raw;
    raw.writeHead(200, {
      'Content-Type': 'application/octet-stream',
      'Content-Length': String(total),
      'Content-Disposition': `attachment; filename="backup.sql.gz"; filename*=UTF-8''${encodedName}`,
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    });
    let clientClosed = false;
    raw.on('close', () => {
      if (!raw.writableEnded) clientClosed = true;
    });
    const closed = new Promise<void>((resolve) => raw.once('close', () => resolve()));
    try {
      let chunk = first;
      let offset = 0;
      for (;;) {
        const buffer = Buffer.from(chunk.data, 'base64');
        if (buffer.length === 0) break;
        offset += buffer.length;
        if (!raw.write(buffer)) await Promise.race([once(raw, 'drain'), closed]);
        if (clientClosed || chunk.eof || offset >= total) break;
        chunk = await databases.readBackupChunk(databaseId, backupName, offset, BACKUP_CHUNK_SIZE);
      }
      if (!raw.writableEnded) raw.end();
    } catch (error) {
      request.log.error({ err: error, databaseId }, 'database backup download stream failed');
      raw.destroy(error instanceof Error ? error : new Error('download failed'));
    }
  });
}
