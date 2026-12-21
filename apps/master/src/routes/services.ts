import type { FastifyInstance } from 'fastify';
import { z, type ZodType } from 'zod';
import {
  CustomServiceDefinitionSchema,
  CustomServiceLogsQuerySchema,
  CustomServiceLogsSchema,
  CustomServiceNameSchema,
  CustomServiceResultSchema,
  ServiceActionRequestSchema,
  ServiceActionResultSchema,
  ServiceOkResultSchema,
  ServiceRunlevelsRequestSchema,
  ServiceRunlevelsResultSchema,
  ServicesOverviewSchema,
} from '@xekipanel/protocol';
import { AppError } from '../errors.js';
import type { AgentGateway } from '../realtime/agent-gateway.js';
import type { NodeService } from '../services/node-service.js';
import { parseQuery, parseWith } from './util.js';

const LIST_TIMEOUT_MS = 90_000;
const ACTION_TIMEOUT_MS = 150_000;

const CustomNameParamsSchema = z.object({ name: CustomServiceNameSchema });
const CustomCreateRequestSchema = z.object({ definition: CustomServiceDefinitionSchema });
const CustomUpdateRequestSchema = z.object({ definition: CustomServiceDefinitionSchema });

export function registerServiceRoutes(
  app: FastifyInstance,
  deps: { nodes: NodeService; agents: AgentGateway },
): void {
  const { nodes, agents } = deps;

  async function call<T>(nodeId: string, method: string, params: unknown, schema: ZodType<T>, timeoutMs = ACTION_TIMEOUT_MS): Promise<T> {
    nodes.getNode(nodeId);
    const raw = await agents.call(nodeId, method, params, timeoutMs);
    const parsed = schema.safeParse(raw);
    if (!parsed.success) throw new AppError(502, 'invalid_agent_response', '节点返回了无效的服务数据');
    return parsed.data;
  }

  app.get<{ Params: { nodeId: string } }>(
    '/api/nodes/:nodeId/services',
    { preHandler: app.authenticate },
    async (request) => call(request.params.nodeId, 'services.list', {}, ServicesOverviewSchema, LIST_TIMEOUT_MS),
  );

  app.post<{ Params: { nodeId: string } }>(
    '/api/nodes/:nodeId/services/action',
    { preHandler: app.authenticate },
    async (request) => {
      const input = parseWith(ServiceActionRequestSchema, request.body ?? {}, '服务操作参数无效');
      return call(request.params.nodeId, 'services.action', input, ServiceActionResultSchema);
    },
  );

  app.put<{ Params: { nodeId: string } }>(
    '/api/nodes/:nodeId/services/runlevels',
    { preHandler: app.authenticate },
    async (request) => {
      const input = parseWith(ServiceRunlevelsRequestSchema, request.body ?? {}, '运行级别参数无效');
      return call(request.params.nodeId, 'services.runlevels', input, ServiceRunlevelsResultSchema);
    },
  );

  app.post<{ Params: { nodeId: string } }>(
    '/api/nodes/:nodeId/services/custom',
    { preHandler: app.authenticate },
    async (request) => {
      const input = parseWith(CustomCreateRequestSchema, request.body ?? {}, '守护进程参数无效');
      return call(request.params.nodeId, 'services.custom.create', input, CustomServiceResultSchema);
    },
  );

  app.get<{ Params: { nodeId: string; name: string } }>(
    '/api/nodes/:nodeId/services/custom/:name',
    { preHandler: app.authenticate },
    async (request) => {
      const params = parseWith(CustomNameParamsSchema, request.params, '自定义服务名称无效');
      return call(request.params.nodeId, 'services.custom.get', { name: params.name }, CustomServiceResultSchema, LIST_TIMEOUT_MS);
    },
  );

  app.put<{ Params: { nodeId: string; name: string } }>(
    '/api/nodes/:nodeId/services/custom/:name',
    { preHandler: app.authenticate },
    async (request) => {
      const params = parseWith(CustomNameParamsSchema, request.params, '自定义服务名称无效');
      const input = parseWith(CustomUpdateRequestSchema, request.body ?? {}, '守护进程参数无效');
      if (input.definition.name !== params.name) {
        throw new AppError(400, 'validation_error', '服务名称不能在编辑时更改');
      }
      return call(
        request.params.nodeId,
        'services.custom.update',
        { name: params.name, definition: input.definition },
        CustomServiceResultSchema,
      );
    },
  );

  app.delete<{ Params: { nodeId: string; name: string } }>(
    '/api/nodes/:nodeId/services/custom/:name',
    { preHandler: app.authenticate },
    async (request) => {
      const params = parseWith(CustomNameParamsSchema, request.params, '自定义服务名称无效');
      await call(request.params.nodeId, 'services.custom.delete', { name: params.name }, ServiceOkResultSchema);
      return { ok: true };
    },
  );

  app.get<{ Params: { nodeId: string; name: string } }>(
    '/api/nodes/:nodeId/services/custom/:name/logs',
    { preHandler: app.authenticate },
    async (request) => {
      const params = parseWith(CustomNameParamsSchema, request.params, '自定义服务名称无效');
      const query = parseQuery(CustomServiceLogsQuerySchema, request.query, '日志查询参数无效');
      return call(
        request.params.nodeId,
        'services.custom.logs',
        { name: params.name, lines: query.lines },
        CustomServiceLogsSchema,
        LIST_TIMEOUT_MS,
      );
    },
  );
}
