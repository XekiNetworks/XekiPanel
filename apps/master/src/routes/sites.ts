import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  CreateSiteRequestSchema,
  ResetSiteConfigRequestSchema,
  SaveSiteConfigRequestSchema,
} from '@xekipanel/protocol';
import type { SiteService } from '../services/site-service.js';
import { parseWith } from './util.js';

const ToggleSchema = z.object({ enabled: z.boolean() });

export function registerSiteRoutes(app: FastifyInstance, deps: { sites: SiteService }): void {
  const { sites } = deps;

  app.get<{ Params: { nodeId: string } }>(
    '/api/nodes/:nodeId/sites',
    { preHandler: app.authenticate },
    async (request) => ({ sites: sites.listSites(request.params.nodeId) }),
  );

  app.post<{ Params: { nodeId: string } }>(
    '/api/nodes/:nodeId/sites',
    { preHandler: app.authenticate },
    async (request) => {
      const input = parseWith(CreateSiteRequestSchema, request.body ?? {}, '站点参数无效');
      return { site: await sites.createSite(request.params.nodeId, input) };
    },
  );

  app.put<{ Params: { siteId: string } }>(
    '/api/sites/:siteId',
    { preHandler: app.authenticate },
    async (request) => {
      const input = parseWith(CreateSiteRequestSchema, request.body ?? {}, '站点参数无效');
      return { site: await sites.updateSite(request.params.siteId, input) };
    },
  );

  app.post<{ Params: { siteId: string } }>(
    '/api/sites/:siteId/apply',
    { preHandler: app.authenticate },
    async (request) => ({ site: await sites.applySite(request.params.siteId) }),
  );

  app.post<{ Params: { siteId: string } }>(
    '/api/sites/:siteId/toggle',
    { preHandler: app.authenticate },
    async (request) => {
      const input = parseWith(ToggleSchema, request.body ?? {}, '站点参数无效');
      return { site: await sites.toggleSite(request.params.siteId, input.enabled) };
    },
  );

  app.get<{ Params: { siteId: string } }>(
    '/api/sites/:siteId/config',
    { preHandler: app.authenticate },
    async (request) => ({ config: await sites.getSiteConfig(request.params.siteId) }),
  );

  app.put<{ Params: { siteId: string } }>(
    '/api/sites/:siteId/config',
    { preHandler: app.authenticate },
    async (request) => {
      const input = parseWith(SaveSiteConfigRequestSchema, request.body ?? {}, '配置参数无效');
      return { site: await sites.saveSiteConfig(request.params.siteId, input) };
    },
  );

  app.post<{ Params: { siteId: string } }>(
    '/api/sites/:siteId/config/reset',
    { preHandler: app.authenticate },
    async (request) => {
      const input = parseWith(ResetSiteConfigRequestSchema, request.body ?? {}, '配置参数无效');
      return { site: await sites.resetSiteConfig(request.params.siteId, input) };
    },
  );

  app.delete<{ Params: { siteId: string } }>(
    '/api/sites/:siteId',
    { preHandler: app.authenticate },
    async (request) => {
      await sites.deleteSite(request.params.siteId);
      return { ok: true };
    },
  );

  app.get<{ Params: { nodeId: string } }>(
    '/api/nodes/:nodeId/sites/runtime',
    { preHandler: app.authenticate },
    async (request) => ({ runtime: await sites.getRuntime(request.params.nodeId) }),
  );

  app.post<{ Params: { nodeId: string } }>(
    '/api/nodes/:nodeId/sites/runtime/install',
    { preHandler: app.authenticate },
    async (request) => sites.installRuntime(request.params.nodeId),
  );

  app.post<{ Params: { nodeId: string } }>(
    '/api/nodes/:nodeId/sites/runtime/reload',
    { preHandler: app.authenticate },
    async (request) => sites.reloadRuntime(request.params.nodeId),
  );

  app.post<{ Params: { nodeId: string } }>(
    '/api/nodes/:nodeId/sites/runtime/remove',
    { preHandler: app.authenticate },
    async (request) => sites.removeRuntime(request.params.nodeId),
  );
}
