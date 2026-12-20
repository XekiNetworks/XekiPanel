import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { InstallAppRequestSchema } from '@xekipanel/protocol';
import type { AppCatalogService } from '../services/app-catalog-service.js';
import { parseQuery, parseWith } from './util.js';

const RefreshQuerySchema = z.object({
  refresh: z.enum(['1', 'true']).optional(),
});

const AppActionSchema = z.object({ action: z.enum(['up', 'stop', 'down']) });

export function registerAppRoutes(app: FastifyInstance, deps: { catalog: AppCatalogService }): void {
  const { catalog } = deps;

  app.get('/api/apps', { preHandler: app.authenticate }, async (request) => {
    const query = parseQuery(RefreshQuerySchema, request.query, '查询参数无效');
    return catalog.getCatalog(query.refresh !== undefined);
  });

  app.get<{ Params: { nodeId: string } }>(
    '/api/nodes/:nodeId/apps/installed',
    { preHandler: app.authenticate },
    async (request) => ({ items: await catalog.listInstalled(request.params.nodeId) }),
  );

  app.post<{ Params: { nodeId: string } }>(
    '/api/nodes/:nodeId/apps/install',
    { preHandler: app.authenticate },
    async (request) => {
      const input = parseWith(InstallAppRequestSchema, request.body ?? {}, '应用安装参数无效');
      return catalog.install(request.params.nodeId, input);
    },
  );

  app.post<{ Params: { appId: string } }>(
    '/api/node-apps/:appId/action',
    { preHandler: app.authenticate },
    async (request) => {
      const input = parseWith(AppActionSchema, request.body ?? {}, '应用操作参数无效');
      return catalog.appAction(request.params.appId, input.action);
    },
  );

  app.delete<{ Params: { appId: string } }>(
    '/api/node-apps/:appId',
    { preHandler: app.authenticate },
    async (request) => {
      await catalog.uninstall(request.params.appId);
      return { ok: true };
    },
  );
}
