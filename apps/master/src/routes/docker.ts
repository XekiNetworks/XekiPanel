import type { FastifyInstance } from 'fastify';
import { z, type ZodType } from 'zod';
import {
  DockerComposeActionRequestSchema,
  DockerComposeActionResultSchema,
  DockerComposeDeployRequestSchema,
  DockerComposeListResultSchema,
  DockerContainerCreateRequestSchema,
  DockerContainerCreatedSchema,
  DockerContainerIdRequestSchema,
  DockerContainerListResultSchema,
  DockerContainerRemoveRequestSchema,
  DockerImageListResultSchema,
  DockerImagePullRequestSchema,
  DockerImageRemoveRequestSchema,
  DockerNetworkCreateRequestSchema,
  DockerNetworkListResultSchema,
  DockerNetworkRemoveRequestSchema,
  DockerResourceIdSchema,
  DockerVolumeCreateRequestSchema,
  DockerVolumeListResultSchema,
  DockerVolumeRemoveRequestSchema,
} from '@xekipanel/protocol';
import { AppError } from '../errors.js';
import type { AgentGateway } from '../realtime/agent-gateway.js';
import type { NodeService } from '../services/node-service.js';
import { parseWith } from './util.js';

const QUICK_TIMEOUT_MS = 25_000;
const PULL_TIMEOUT_MS = 610_000;
const COMPOSE_TIMEOUT_MS = 330_000;
const RECREATE_TIMEOUT_MS = 60_000;

const ContainerActionSchema = z.object({
  id: DockerResourceIdSchema,
  action: z.enum(['start', 'stop', 'restart', 'recreate']),
});
const ComposeReadSchema = z.object({ name: DockerComposeDeployRequestSchema.shape.name });
const ComposeContentSchema = z.object({ name: z.string(), content: z.string() });
const OkSchema = z.object({ ok: z.literal(true) });

export function registerDockerRoutes(
  app: FastifyInstance,
  deps: { nodes: NodeService; agents: AgentGateway },
): void {
  const { nodes, agents } = deps;

  async function call<T>(nodeId: string, method: string, params: unknown, schema: ZodType<T>, timeoutMs = QUICK_TIMEOUT_MS): Promise<T> {
    nodes.getNode(nodeId);
    const raw = await agents.call(nodeId, method, params, timeoutMs);
    const parsed = schema.safeParse(raw);
    if (!parsed.success) throw new AppError(502, 'invalid_agent_response', '节点返回了无效的 Docker 数据');
    return parsed.data;
  }

  app.get<{ Params: { nodeId: string } }>(
    '/api/nodes/:nodeId/docker/containers',
    { preHandler: app.authenticate },
    async (request) => call(request.params.nodeId, 'docker.containers.list', {}, DockerContainerListResultSchema),
  );

  app.post<{ Params: { nodeId: string } }>(
    '/api/nodes/:nodeId/docker/containers',
    { preHandler: app.authenticate },
    async (request) => {
      const input = parseWith(DockerContainerCreateRequestSchema, request.body ?? {}, '容器参数无效');
      return call(request.params.nodeId, 'docker.containers.create', input, DockerContainerCreatedSchema);
    },
  );

  app.post<{ Params: { nodeId: string } }>(
    '/api/nodes/:nodeId/docker/containers/action',
    { preHandler: app.authenticate },
    async (request) => {
      const input = parseWith(ContainerActionSchema, request.body, '容器操作参数无效');
      if (input.action === 'recreate') {
        return call(
          request.params.nodeId,
          'docker.containers.recreate',
          { id: input.id },
          DockerContainerCreatedSchema,
          RECREATE_TIMEOUT_MS,
        );
      }
      await call(request.params.nodeId, `docker.containers.${input.action}`, { id: input.id }, OkSchema);
      return { ok: true };
    },
  );

  app.post<{ Params: { nodeId: string } }>(
    '/api/nodes/:nodeId/docker/containers/remove',
    { preHandler: app.authenticate },
    async (request) => {
      const input = parseWith(DockerContainerRemoveRequestSchema, request.body, '容器操作参数无效');
      await call(request.params.nodeId, 'docker.containers.remove', input, OkSchema);
      return { ok: true };
    },
  );

  app.get<{ Params: { nodeId: string } }>(
    '/api/nodes/:nodeId/docker/images',
    { preHandler: app.authenticate },
    async (request) => call(request.params.nodeId, 'docker.images.list', {}, DockerImageListResultSchema),
  );

  app.post<{ Params: { nodeId: string } }>(
    '/api/nodes/:nodeId/docker/images/pull',
    { preHandler: app.authenticate },
    async (request) => {
      const input = parseWith(DockerImagePullRequestSchema, request.body, '镜像参数无效');
      await call(request.params.nodeId, 'docker.images.pull', input, OkSchema, PULL_TIMEOUT_MS);
      return { ok: true };
    },
  );

  app.post<{ Params: { nodeId: string } }>(
    '/api/nodes/:nodeId/docker/images/remove',
    { preHandler: app.authenticate },
    async (request) => {
      const input = parseWith(DockerImageRemoveRequestSchema, request.body, '镜像参数无效');
      await call(request.params.nodeId, 'docker.images.remove', input, OkSchema);
      return { ok: true };
    },
  );

  app.get<{ Params: { nodeId: string } }>(
    '/api/nodes/:nodeId/docker/networks',
    { preHandler: app.authenticate },
    async (request) => call(request.params.nodeId, 'docker.networks.list', {}, DockerNetworkListResultSchema),
  );

  app.post<{ Params: { nodeId: string } }>(
    '/api/nodes/:nodeId/docker/networks',
    { preHandler: app.authenticate },
    async (request) => {
      const input = parseWith(DockerNetworkCreateRequestSchema, request.body ?? {}, '网络参数无效');
      return call(request.params.nodeId, 'docker.networks.create', input, z.object({ id: z.string() }));
    },
  );

  app.post<{ Params: { nodeId: string } }>(
    '/api/nodes/:nodeId/docker/networks/remove',
    { preHandler: app.authenticate },
    async (request) => {
      const input = parseWith(DockerNetworkRemoveRequestSchema, request.body, '网络参数无效');
      await call(request.params.nodeId, 'docker.networks.remove', input, OkSchema);
      return { ok: true };
    },
  );

  app.get<{ Params: { nodeId: string } }>(
    '/api/nodes/:nodeId/docker/volumes',
    { preHandler: app.authenticate },
    async (request) => call(request.params.nodeId, 'docker.volumes.list', {}, DockerVolumeListResultSchema),
  );

  app.post<{ Params: { nodeId: string } }>(
    '/api/nodes/:nodeId/docker/volumes',
    { preHandler: app.authenticate },
    async (request) => {
      const input = parseWith(DockerVolumeCreateRequestSchema, request.body ?? {}, '数据卷参数无效');
      await call(request.params.nodeId, 'docker.volumes.create', input, OkSchema);
      return { ok: true };
    },
  );

  app.post<{ Params: { nodeId: string } }>(
    '/api/nodes/:nodeId/docker/volumes/remove',
    { preHandler: app.authenticate },
    async (request) => {
      const input = parseWith(DockerVolumeRemoveRequestSchema, request.body, '数据卷参数无效');
      await call(request.params.nodeId, 'docker.volumes.remove', input, OkSchema);
      return { ok: true };
    },
  );

  app.get<{ Params: { nodeId: string } }>(
    '/api/nodes/:nodeId/docker/compose',
    { preHandler: app.authenticate },
    async (request) => call(request.params.nodeId, 'docker.compose.list', {}, DockerComposeListResultSchema),
  );

  app.post<{ Params: { nodeId: string } }>(
    '/api/nodes/:nodeId/docker/compose/read',
    { preHandler: app.authenticate },
    async (request) => {
      const input = parseWith(ComposeReadSchema, request.body, 'Compose 参数无效');
      return call(request.params.nodeId, 'docker.compose.read', input, ComposeContentSchema);
    },
  );

  app.post<{ Params: { nodeId: string } }>(
    '/api/nodes/:nodeId/docker/compose/deploy',
    { preHandler: app.authenticate },
    async (request) => {
      const input = parseWith(DockerComposeDeployRequestSchema, request.body, 'Compose 参数无效');
      return call(request.params.nodeId, 'docker.compose.deploy', input, DockerComposeActionResultSchema, COMPOSE_TIMEOUT_MS);
    },
  );

  app.post<{ Params: { nodeId: string } }>(
    '/api/nodes/:nodeId/docker/compose/:action',
    { preHandler: app.authenticate },
    async (request) => {
      const action = (request.params as { action?: string }).action;
      if (action !== 'up' && action !== 'stop' && action !== 'down') {
        throw new AppError(404, 'not_found', '不支持的 Compose 操作');
      }
      const input = parseWith(DockerComposeActionRequestSchema, request.body, 'Compose 参数无效');
      return call(
        request.params.nodeId,
        `docker.compose.${action}`,
        input,
        DockerComposeActionResultSchema,
        COMPOSE_TIMEOUT_MS,
      );
    },
  );

  // Keep the unused id request schema referenced so future direct-ID routes stay in sync with the protocol.
  void DockerContainerIdRequestSchema;
}
