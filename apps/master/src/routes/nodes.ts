import type { FastifyInstance } from 'fastify';
import {
  CreateRegistrationTokenSchema,
  KillProcessParamsSchema,
  PortListResultSchema,
  ProcessListParamsSchema,
  ProcessListResultSchema,
  RPC_DEFAULT_TIMEOUT_MS,
  TelemetryHistoryRangeSchema,
  UpdateNodeSchema,
  type RegistrationTokenCreated,
} from '@xekipanel/protocol';
import type { MasterConfig } from '../config/index.js';
import { AppError } from '../errors.js';
import type { AgentGateway } from '../realtime/agent-gateway.js';
import type { RealtimeBus } from '../realtime/bus.js';
import type { NodeService } from '../services/node-service.js';
import type { TelemetryService } from '../services/telemetry-service.js';
import { getPublicBaseUrl, shellSingleQuote } from './http.js';

export interface NodeRouteDeps {
  config: MasterConfig;
  nodes: NodeService;
  telemetry: TelemetryService;
  agentGateway: AgentGateway;
  bus: RealtimeBus;
}

export function registerNodeRoutes(app: FastifyInstance, deps: NodeRouteDeps): void {
  const { config, nodes, telemetry, agentGateway, bus } = deps;

  app.get('/api/nodes', { preHandler: app.authenticate }, async () => {
    return { nodes: nodes.listNodes() };
  });

  app.post('/api/nodes/registration-tokens', { preHandler: app.authenticate }, async (request) => {
    const parsed = CreateRegistrationTokenSchema.safeParse(request.body ?? {});
    if (!parsed.success) throw new AppError(400, 'validation_error', '参数无效');
    const issued = nodes.issueRegistrationToken(request.authUser!.id, parsed.data);
    const baseUrl = getPublicBaseUrl(request, config);
    const installScriptUrl = `${baseUrl}/install.sh?token=${encodeURIComponent(issued.token)}`;
    const response: RegistrationTokenCreated = {
      id: issued.id,
      token: issued.token,
      expiresAt: issued.expiresAt,
      installScriptUrl,
      installCommand: `curl -fsSL ${shellSingleQuote(installScriptUrl)} | sudo bash`,
      uninstallCommand: `curl -fsSL ${shellSingleQuote(`${baseUrl}/uninstall.sh`)} | sudo bash`,
    };
    return response;
  });

  app.get<{ Params: { nodeId: string } }>('/api/nodes/:nodeId', { preHandler: app.authenticate }, async (request) => {
    const node = nodes.getNode(request.params.nodeId);
    return { node, telemetry: telemetry.latestFor(node.id) };
  });

  app.patch<{ Params: { nodeId: string } }>(
    '/api/nodes/:nodeId',
    { preHandler: app.authenticate },
    async (request) => {
      const parsed = UpdateNodeSchema.safeParse(request.body);
      if (!parsed.success) throw new AppError(400, 'validation_error', '参数无效');
      const node = nodes.updateNode(request.params.nodeId, parsed.data);
      bus.emit('node:updated', node);
      return { node };
    },
  );

  app.delete<{ Params: { nodeId: string } }>(
    '/api/nodes/:nodeId',
    { preHandler: app.authenticate },
    async (request) => {
      const nodeId = request.params.nodeId;
      nodes.getNode(nodeId);
      agentGateway.disconnectNode(nodeId, 'removed');
      nodes.deleteNode(nodeId);
      telemetry.removeNode(nodeId);
      bus.emit('node:removed', { nodeId });
      return { ok: true };
    },
  );

  app.get<{ Params: { nodeId: string } }>(
    '/api/nodes/:nodeId/telemetry/history',
    { preHandler: app.authenticate },
    async (request) => {
      const node = nodes.getNode(request.params.nodeId);
      const rawRange = (request.query as { range?: unknown } | undefined)?.range ?? '1h';
      const parsedRange = TelemetryHistoryRangeSchema.safeParse(rawRange);
      if (!parsedRange.success) throw new AppError(400, 'validation_error', '时间范围无效');
      return telemetry.history(node.id, parsedRange.data);
    },
  );

  app.get<{ Params: { nodeId: string } }>(
    '/api/nodes/:nodeId/processes',
    { preHandler: app.authenticate },
    async (request) => {
      nodes.getNode(request.params.nodeId);
      const query = request.query as { query?: unknown; limit?: unknown } | undefined;
      const parsed = ProcessListParamsSchema.safeParse({
        query: typeof query?.query === 'string' ? query.query : '',
        limit: query?.limit,
      });
      if (!parsed.success) throw new AppError(400, 'validation_error', '进程查询参数无效');
      const data = await agentGateway.call(request.params.nodeId, 'system.processes', parsed.data, RPC_DEFAULT_TIMEOUT_MS);
      const result = ProcessListResultSchema.safeParse(data);
      if (!result.success) throw new AppError(502, 'invalid_agent_response', '节点返回了无效响应');
      return result.data;
    },
  );

  app.post<{ Params: { nodeId: string } }>(
    '/api/nodes/:nodeId/processes/kill',
    { preHandler: app.authenticate },
    async (request) => {
      nodes.getNode(request.params.nodeId);
      const parsed = KillProcessParamsSchema.safeParse(request.body);
      if (!parsed.success) throw new AppError(400, 'validation_error', '进程参数无效');
      await agentGateway.call(request.params.nodeId, 'system.killProcess', parsed.data, RPC_DEFAULT_TIMEOUT_MS);
      return { ok: true };
    },
  );

  app.get<{ Params: { nodeId: string } }>(
    '/api/nodes/:nodeId/ports',
    { preHandler: app.authenticate },
    async (request) => {
      nodes.getNode(request.params.nodeId);
      const data = await agentGateway.call(request.params.nodeId, 'system.ports', {}, RPC_DEFAULT_TIMEOUT_MS);
      const result = PortListResultSchema.safeParse(data);
      if (!result.success) throw new AppError(502, 'invalid_agent_response', '节点返回了无效响应');
      return result.data;
    },
  );
}
