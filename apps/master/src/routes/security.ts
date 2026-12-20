import type { FastifyInstance } from 'fastify';
import { z, type ZodType } from 'zod';
import {
  FirewallRuleInputSchema,
  FirewallStatusSchema,
  FirewallToggleSchema,
  SshApplyResultSchema,
  SshHardeningSchema,
  SshStatusSchema,
} from '@xekipanel/protocol';
import { AppError } from '../errors.js';
import type { AgentGateway } from '../realtime/agent-gateway.js';
import type { NodeService } from '../services/node-service.js';
import { parseWith } from './util.js';

const RuleNumberSchema = z.object({ number: z.coerce.number().int().min(1) });

export function registerSecurityRoutes(
  app: FastifyInstance,
  deps: { nodes: NodeService; agents: AgentGateway },
): void {
  const { nodes, agents } = deps;

  async function call<T>(nodeId: string, method: string, params: unknown, schema: ZodType<T>, timeoutMs = 30_000): Promise<T> {
    nodes.getNode(nodeId);
    const raw = await agents.call(nodeId, method, params, timeoutMs);
    const parsed = schema.safeParse(raw);
    if (!parsed.success) throw new AppError(502, 'invalid_agent_response', '节点返回了无效的安全设置数据');
    return parsed.data;
  }

  app.get<{ Params: { nodeId: string } }>(
    '/api/nodes/:nodeId/firewall',
    { preHandler: app.authenticate },
    async (request) => call(request.params.nodeId, 'security.firewall.status', {}, FirewallStatusSchema),
  );

  app.post<{ Params: { nodeId: string } }>(
    '/api/nodes/:nodeId/firewall/rules',
    { preHandler: app.authenticate },
    async (request) => {
      const input = parseWith(FirewallRuleInputSchema, request.body ?? {}, '防火墙规则参数无效');
      return call(request.params.nodeId, 'security.firewall.addRule', input, FirewallStatusSchema);
    },
  );

  app.delete<{ Params: { nodeId: string; number: string } }>(
    '/api/nodes/:nodeId/firewall/rules/:number',
    { preHandler: app.authenticate },
    async (request) => {
      const params = parseWith(RuleNumberSchema, { number: request.params.number }, '规则编号无效');
      return call(request.params.nodeId, 'security.firewall.deleteRule', { number: params.number }, FirewallStatusSchema);
    },
  );

  app.post<{ Params: { nodeId: string } }>(
    '/api/nodes/:nodeId/firewall/toggle',
    { preHandler: app.authenticate },
    async (request) => {
      const input = parseWith(FirewallToggleSchema, request.body ?? {}, '参数无效');
      return call(request.params.nodeId, 'security.firewall.setEnabled', input, FirewallStatusSchema);
    },
  );

  app.post<{ Params: { nodeId: string } }>(
    '/api/nodes/:nodeId/firewall/reload',
    { preHandler: app.authenticate },
    async (request) => call(request.params.nodeId, 'security.firewall.reload', {}, FirewallStatusSchema),
  );

  app.get<{ Params: { nodeId: string } }>(
    '/api/nodes/:nodeId/ssh',
    { preHandler: app.authenticate },
    async (request) => call(request.params.nodeId, 'security.ssh.status', {}, SshStatusSchema),
  );

  app.post<{ Params: { nodeId: string } }>(
    '/api/nodes/:nodeId/ssh',
    { preHandler: app.authenticate },
    async (request) => {
      const input = parseWith(SshHardeningSchema, request.body ?? {}, 'SSH 加固参数无效');
      return call(request.params.nodeId, 'security.ssh.apply', input, SshApplyResultSchema, 45_000);
    },
  );
}
