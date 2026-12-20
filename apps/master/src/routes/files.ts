import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z, type ZodType } from 'zod';
import {
  FileArchiveResultSchema,
  FileChmodRequestSchema,
  FileChownRequestSchema,
  FileCompressBatchRequestSchema,
  FileCompressRequestSchema,
  FileDownloadChunkRequestSchema,
  FileDownloadChunkSchema,
  FileDownloadInfoSchema,
  FileDownloadTicketRequestSchema,
  FileEntrySchema,
  FileExtractRequestSchema,
  FileExtractResultSchema,
  FileListParamsSchema,
  FileListResultSchema,
  FileMetaSchema,
  FileMkdirRequestSchema,
  FilePathRequestSchema,
  FileReadParamsSchema,
  FileReadResultSchema,
  FileRenameRequestSchema,
  FileUploadQuerySchema,
  FileWriteRequestSchema,
  FileWriteResultSchema,
  TrashDeleteRequestSchema,
  TrashEntrySchema,
  TrashListResultSchema,
  TrashRestoreRequestSchema,
} from '@xekipanel/protocol';
import { AppError } from '../errors.js';
import type { JwtUserPayload } from '../realtime/client-gateway.js';
import type { AgentGateway } from '../realtime/agent-gateway.js';
import type { AuthService } from '../services/auth-service.js';
import type { NodeService } from '../services/node-service.js';
import { parseQuery, parseWith } from './util.js';

const DOWNLOAD_CHUNK_SIZE = 256 * 1024;
const UPLOAD_CHUNK_SIZE = 256 * 1024;
const TRANSFER_TIMEOUT_MS = 30_000;
const UPLOAD_TIMEOUT_MS = 60_000;
// Large recursive filesystem operations and archives can legitimately run for many minutes.
const LONG_FILE_OP_TIMEOUT_MS = 30 * 60_000;

const UploadBeginSchema = z.object({ uploadId: z.string() });
const UploadChunkResultSchema = z.object({ received: z.number() });
const OkSchema = z.object({ ok: z.literal(true) });

export function registerFileRoutes(
  app: FastifyInstance,
  deps: { nodes: NodeService; agents: AgentGateway; authService: AuthService },
): void {
  const { nodes, agents, authService } = deps;

  async function call<T>(nodeId: string, method: string, params: unknown, schema: ZodType<T>, timeoutMs = 20_000): Promise<T> {
    const raw = await agents.call(nodeId, method, params, timeoutMs);
    const parsed = schema.safeParse(raw);
    if (!parsed.success) throw new AppError(502, 'invalid_agent_response', '节点返回了无效的文件数据');
    return parsed.data;
  }

  app.get<{ Params: { nodeId: string } }>(
    '/api/nodes/:nodeId/files/meta',
    { preHandler: app.authenticate },
    async (request) => {
      nodes.getNode(request.params.nodeId);
      return call(request.params.nodeId, 'files.meta', {}, FileMetaSchema);
    },
  );

  app.get<{ Params: { nodeId: string } }>(
    '/api/nodes/:nodeId/files/list',
    { preHandler: app.authenticate },
    async (request) => {
      nodes.getNode(request.params.nodeId);
      const input = parseQuery(FileListParamsSchema, request.query, '目录参数无效');
      return call(request.params.nodeId, 'files.list', input, FileListResultSchema);
    },
  );

  app.post<{ Params: { nodeId: string } }>(
    '/api/nodes/:nodeId/files/mkdir',
    { preHandler: app.authenticate },
    async (request) => {
      nodes.getNode(request.params.nodeId);
      const input = parseWith(FileMkdirRequestSchema, request.body, '目录参数无效');
      return call(request.params.nodeId, 'files.mkdir', input, FileEntrySchema);
    },
  );

  app.post<{ Params: { nodeId: string } }>(
    '/api/nodes/:nodeId/files/create',
    { preHandler: app.authenticate },
    async (request) => {
      nodes.getNode(request.params.nodeId);
      const input = parseWith(FilePathRequestSchema, request.body, '文件参数无效');
      return call(request.params.nodeId, 'files.create', input, FileEntrySchema);
    },
  );

  app.post<{ Params: { nodeId: string } }>(
    '/api/nodes/:nodeId/files/rename',
    { preHandler: app.authenticate },
    async (request) => {
      nodes.getNode(request.params.nodeId);
      const input = parseWith(FileRenameRequestSchema, request.body, '重命名参数无效');
      return call(request.params.nodeId, 'files.rename', input, FileEntrySchema);
    },
  );

  app.post<{ Params: { nodeId: string } }>(
    '/api/nodes/:nodeId/files/delete',
    { preHandler: app.authenticate },
    async (request) => {
      nodes.getNode(request.params.nodeId);
      const input = parseWith(FilePathRequestSchema, request.body, '文件参数无效');
      return call(request.params.nodeId, 'files.delete', input, TrashEntrySchema, LONG_FILE_OP_TIMEOUT_MS);
    },
  );

  app.post<{ Params: { nodeId: string } }>(
    '/api/nodes/:nodeId/files/chmod',
    { preHandler: app.authenticate },
    async (request) => {
      nodes.getNode(request.params.nodeId);
      const input = parseWith(FileChmodRequestSchema, request.body, '权限参数无效');
      await call(request.params.nodeId, 'files.chmod', input, OkSchema, LONG_FILE_OP_TIMEOUT_MS);
      return { ok: true };
    },
  );

  app.post<{ Params: { nodeId: string } }>(
    '/api/nodes/:nodeId/files/chown',
    { preHandler: app.authenticate },
    async (request) => {
      nodes.getNode(request.params.nodeId);
      const input = parseWith(FileChownRequestSchema, request.body, '所有者参数无效');
      await call(request.params.nodeId, 'files.chown', input, OkSchema, LONG_FILE_OP_TIMEOUT_MS);
      return { ok: true };
    },
  );

  app.get<{ Params: { nodeId: string } }>(
    '/api/nodes/:nodeId/files/read',
    { preHandler: app.authenticate },
    async (request) => {
      nodes.getNode(request.params.nodeId);
      const input = parseQuery(FileReadParamsSchema, request.query, '文件参数无效');
      return call(request.params.nodeId, 'files.read', input, FileReadResultSchema);
    },
  );

  app.post<{ Params: { nodeId: string } }>(
    '/api/nodes/:nodeId/files/write',
    { preHandler: app.authenticate },
    async (request) => {
      nodes.getNode(request.params.nodeId);
      const input = parseWith(FileWriteRequestSchema, request.body, '文件内容参数无效');
      return call(request.params.nodeId, 'files.write', input, FileWriteResultSchema, 30_000);
    },
  );

  app.post<{ Params: { nodeId: string } }>(
    '/api/nodes/:nodeId/files/compress',
    { preHandler: app.authenticate },
    async (request) => {
      nodes.getNode(request.params.nodeId);
      const input = parseWith(FileCompressRequestSchema, request.body, '压缩参数无效');
      return call(request.params.nodeId, 'files.archive.compress', input, FileArchiveResultSchema, LONG_FILE_OP_TIMEOUT_MS);
    },
  );

  app.post<{ Params: { nodeId: string } }>(
    '/api/nodes/:nodeId/files/compress-batch',
    { preHandler: app.authenticate },
    async (request) => {
      nodes.getNode(request.params.nodeId);
      const input = parseWith(FileCompressBatchRequestSchema, request.body, '压缩参数无效');
      return call(request.params.nodeId, 'files.archive.compressMany', input, FileArchiveResultSchema, LONG_FILE_OP_TIMEOUT_MS);
    },
  );

  app.post<{ Params: { nodeId: string } }>(
    '/api/nodes/:nodeId/files/extract',
    { preHandler: app.authenticate },
    async (request) => {
      nodes.getNode(request.params.nodeId);
      const input = parseWith(FileExtractRequestSchema, request.body, '解压参数无效');
      return call(request.params.nodeId, 'files.archive.extract', input, FileExtractResultSchema, LONG_FILE_OP_TIMEOUT_MS);
    },
  );

  app.get<{ Params: { nodeId: string } }>(
    '/api/nodes/:nodeId/files/trash',
    { preHandler: app.authenticate },
    async (request) => {
      nodes.getNode(request.params.nodeId);
      return call(request.params.nodeId, 'files.trash.list', {}, TrashListResultSchema);
    },
  );

  app.post<{ Params: { nodeId: string } }>(
    '/api/nodes/:nodeId/files/trash/restore',
    { preHandler: app.authenticate },
    async (request) => {
      nodes.getNode(request.params.nodeId);
      const input = parseWith(TrashRestoreRequestSchema, request.body, '回收站参数无效');
      return call(request.params.nodeId, 'files.trash.restore', input, FileEntrySchema, LONG_FILE_OP_TIMEOUT_MS);
    },
  );

  app.post<{ Params: { nodeId: string } }>(
    '/api/nodes/:nodeId/files/trash/delete',
    { preHandler: app.authenticate },
    async (request) => {
      nodes.getNode(request.params.nodeId);
      const input = parseWith(TrashDeleteRequestSchema, request.body, '回收站参数无效');
      await call(request.params.nodeId, 'files.trash.delete', input, OkSchema, LONG_FILE_OP_TIMEOUT_MS);
      return { ok: true };
    },
  );

  app.post<{ Params: { nodeId: string } }>(
    '/api/nodes/:nodeId/files/trash/empty',
    { preHandler: app.authenticate },
    async (request) => {
      nodes.getNode(request.params.nodeId);
      await call(request.params.nodeId, 'files.trash.empty', {}, OkSchema, LONG_FILE_OP_TIMEOUT_MS);
      return { ok: true };
    },
  );

  app.post<{ Params: { nodeId: string } }>(
    '/api/nodes/:nodeId/files/download-ticket',
    { preHandler: app.authenticate },
    async (request) => {
      const nodeId = request.params.nodeId;
      nodes.getNode(nodeId);
      const input = parseWith(FileDownloadTicketRequestSchema, request.body, '下载参数无效');
      // Validate up front so missing/permission errors surface as normal JSON errors, not a broken download.
      await call(nodeId, 'files.download.info', { path: input.path }, FileDownloadInfoSchema);
      const user = request.authUser!;
      const ticket = app.jwt.sign(
        { sub: user.id, username: user.username, role: user.role, typ: 'download', nodeId, path: input.path },
        { expiresIn: 120 },
      );
      return { ticket, url: `/api/files/download?ticket=${encodeURIComponent(ticket)}` };
    },
  );

  app.get('/api/files/download', async (request: FastifyRequest, reply: FastifyReply) => {
    const query = parseQuery(z.object({ ticket: z.string().min(16).max(4096) }), request.query, '下载凭证无效');
    let payload: JwtUserPayload;
    try {
      payload = app.jwt.verify<JwtUserPayload>(query.ticket);
    } catch {
      throw new AppError(401, 'invalid_ticket', '下载凭证无效或已过期');
    }
    if (payload.typ !== 'download' || typeof payload.nodeId !== 'string' || typeof payload.path !== 'string') {
      throw new AppError(401, 'invalid_ticket', '下载凭证无效或已过期');
    }
    if (!authService.findUser(payload.sub)) throw new AppError(401, 'invalid_ticket', '下载凭证无效或已过期');
    const input = parseWith(FilePathRequestSchema, { path: payload.path }, '下载路径无效');
    nodes.getNode(payload.nodeId);
    const info = await call(payload.nodeId, 'files.download.info', input, FileDownloadInfoSchema);
    const encodedName = encodeURIComponent(info.name);

    reply.hijack();
    const raw = reply.raw;
    raw.writeHead(200, {
      'Content-Type': 'application/octet-stream',
      'Content-Length': String(info.size),
      'Content-Disposition': `attachment; filename="download"; filename*=UTF-8''${encodedName}`,
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    });
    let clientClosed = false;
    // IncomingMessage 'close' fires as soon as the GET request is consumed, so watch the response socket instead.
    raw.on('close', () => {
      if (!raw.writableEnded) clientClosed = true;
    });
    const closed = new Promise<void>((resolve) => raw.once('close', () => resolve()));
    try {
      let offset = 0;
      while (offset < info.size && !clientClosed) {
        const chunk = await call(
          payload.nodeId,
          'files.download.chunk',
          { path: input.path, offset, length: DOWNLOAD_CHUNK_SIZE },
          FileDownloadChunkSchema,
          TRANSFER_TIMEOUT_MS,
        );
        const buffer = Buffer.from(chunk.data, 'base64');
        if (buffer.length === 0) break;
        offset += buffer.length;
        if (!raw.write(buffer)) {
          await Promise.race([once(raw, 'drain'), closed]);
        }
        if (chunk.eof) break;
      }
      if (!raw.writableEnded) raw.end();
    } catch (error) {
      request.log.error({ err: error, nodeId: payload.nodeId }, 'file download stream failed');
      raw.destroy(error instanceof Error ? error : new Error('download failed'));
    }
  });

  app.post<{ Params: { nodeId: string } }>(
    '/api/nodes/:nodeId/files/upload',
    { preHandler: app.authenticate },
    async (request: FastifyRequest<{ Params: { nodeId: string } }>, reply: FastifyReply) => {
      const nodeId = request.params.nodeId;
      nodes.getNode(nodeId);
      const query = parseQuery(FileUploadQuerySchema, request.query, '上传参数无效');
      const stream = request.body as AsyncIterable<unknown> | undefined;
      if (!stream || typeof (stream as { [Symbol.asyncIterator]?: unknown })[Symbol.asyncIterator] !== 'function') {
        throw new AppError(400, 'invalid_upload', '上传请求必须使用 application/octet-stream');
      }
      const uploadId = randomUUID();
      let began = false;
      try {
        await call(nodeId, 'files.upload.begin', { uploadId, path: query.path, overwrite: query.overwrite }, UploadBeginSchema);
        began = true;
        let offset = 0;
        let pending: Buffer = Buffer.alloc(0);
        const sendChunk = async (piece: Buffer) => {
          if (piece.length === 0) return;
          const result = await call(
            nodeId,
            'files.upload.chunk',
            { uploadId, offset, data: piece.toString('base64') },
            UploadChunkResultSchema,
            UPLOAD_TIMEOUT_MS,
          );
          if (result.received !== offset + piece.length) {
            throw new AppError(502, 'upload_offset_mismatch', '节点上传偏移不一致');
          }
          offset += piece.length;
        };
        for await (const rawChunk of stream) {
          const chunk = Buffer.isBuffer(rawChunk)
            ? rawChunk
            : typeof rawChunk === 'string'
              ? Buffer.from(rawChunk)
              : Buffer.from(rawChunk as Uint8Array);
          pending = pending.length > 0 ? Buffer.concat([pending, chunk]) : chunk;
          while (pending.length >= UPLOAD_CHUNK_SIZE) {
            const piece = pending.subarray(0, UPLOAD_CHUNK_SIZE);
            pending = pending.subarray(UPLOAD_CHUNK_SIZE);
            await sendChunk(piece);
          }
        }
        if (pending.length > 0) await sendChunk(pending);
        const entry = await call(nodeId, 'files.upload.finish', { uploadId }, FileEntrySchema, 60_000);
        return { entry };
      } catch (error) {
        if (began) await agents.call(nodeId, 'files.upload.abort', { uploadId }, 5000).catch(() => undefined);
        // The request body may still be in flight; close this connection after the error response instead of
        // letting a keep-alive client reuse a half-consumed upload socket.
        (stream as { resume?: () => void }).resume?.();
        reply.header('Connection', 'close');
        reply.raw.shouldKeepAlive = false;
        throw error;
      }
    },
  );
}
