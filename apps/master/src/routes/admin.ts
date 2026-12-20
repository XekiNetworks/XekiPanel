import { readFile } from 'node:fs/promises';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  AuditLogQuerySchema,
  CreateUserRequestSchema,
  UpdateUserRequestSchema,
} from '@xekipanel/protocol';
import type { MasterConfig } from '../config/index.js';
import { AGENT_DOWNLOAD_PREFIX, VERSION } from '../constants.js';
import { AppError } from '../errors.js';
import type { AgentGateway } from '../realtime/agent-gateway.js';
import type { AuditService } from '../services/audit-service.js';
import type { AuthService } from '../services/auth-service.js';
import type { NodeService } from '../services/node-service.js';
import { getPublicBaseUrl } from './http.js';
import { parseQuery, parseWith } from './util.js';

const UpdateResultSchema = z.object({
  ok: z.literal(true),
  previousVersion: z.string(),
  version: z.string(),
});

function archToAgentArch(arch: string | undefined): 'amd64' | 'arm64' | null {
  const value = (arch ?? '').toLowerCase();
  if (value === 'amd64' || value === 'x86_64' || value === 'x64') return 'amd64';
  if (value === 'arm64' || value === 'aarch64') return 'arm64';
  return null;
}

export function registerAdminRoutes(
  app: FastifyInstance,
  deps: {
    authService: AuthService;
    auditService: AuditService;
    nodes: NodeService;
    agents: AgentGateway;
    config: MasterConfig;
  },
): void {
  const { authService, auditService, nodes, agents, config } = deps;

  app.get('/api/users', { preHandler: app.authenticate }, async () => ({ users: authService.listUsers() }));

  app.post('/api/users', { preHandler: app.authenticate }, async (request) => {
    const input = parseWith(CreateUserRequestSchema, request.body ?? {}, '用户参数无效');
    return { user: await authService.createUser(input) };
  });

  app.patch<{ Params: { userId: string } }>(
    '/api/users/:userId',
    { preHandler: app.authenticate },
    async (request) => {
      const input = parseWith(UpdateUserRequestSchema, request.body ?? {}, '用户参数无效');
      return { user: await authService.updateUser(request.params.userId, input, request.authUser!.id) };
    },
  );

  app.delete<{ Params: { userId: string } }>(
    '/api/users/:userId',
    { preHandler: app.authenticate },
    async (request) => {
      authService.deleteUser(request.params.userId, request.authUser!.id);
      return { ok: true };
    },
  );

  app.get('/api/audit-logs', { preHandler: app.authenticate }, async (request) => {
    const query = parseQuery(AuditLogQuerySchema, request.query, '查询参数无效');
    return auditService.list(query);
  });

  app.post<{ Params: { nodeId: string } }>(
    '/api/nodes/:nodeId/update',
    { preHandler: app.authenticate },
    async (request) => {
      const node = nodes.getNode(request.params.nodeId);
      const arch = archToAgentArch(node.info?.arch);
      if (!arch) throw new AppError(400, 'unsupported_arch', '节点架构不支持在线更新');
      const filename = `${AGENT_DOWNLOAD_PREFIX}${arch}`;
      const checksumPath = path.join(config.agent.binary_dir, `${filename}.sha256`);
      let sha256: string;
      try {
        sha256 = (await readFile(checksumPath, 'utf8')).trim().split(/\s+/)[0] ?? '';
      } catch {
        throw new AppError(404, 'agent_binary_missing', 'Master 未找到对应架构的 Agent 二进制');
      }
      if (!/^[0-9a-f]{64}$/i.test(sha256)) throw new AppError(500, 'agent_binary_invalid', 'Agent 校验文件无效');
      const baseUrl = getPublicBaseUrl(request, config);
      const url = `${baseUrl}/downloads/${filename}`;
      const raw = await agents.call(node.id, 'agent.update', { url, sha256, version: VERSION }, 6 * 60 * 1000);
      const parsed = UpdateResultSchema.safeParse(raw);
      if (!parsed.success) throw new AppError(502, 'invalid_agent_response', '节点返回了无效的更新结果');
      return parsed.data;
    },
  );
}
