import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { AGENT_DOWNLOAD_PREFIX, VERSION } from '../constants.js';
import type { MasterConfig } from '../config/index.js';
import { renderInstallScript, renderUninstallScript } from '../installer/scripts.js';
import type { NodeService } from '../services/node-service.js';
import { getPublicBaseUrl } from './http.js';

const DOWNLOAD_FILE_PATTERN = /^xekipanel-agent-linux-(amd64|arm64)(\.sha256)?$/;
const TOKEN_PATTERN = /^[A-Za-z0-9_-]{16,256}$/;

export function registerSystemRoutes(
  app: FastifyInstance,
  deps: { config: MasterConfig; nodes: NodeService },
): void {
  const { config, nodes } = deps;

  app.get('/api/health', async () => ({ status: 'ok', version: VERSION, time: Date.now() }));

  app.get('/api/meta', { preHandler: app.authenticate }, async () => ({
    version: VERSION,
    alertsEnabled: config.alerts.enabled,
  }));

  app.get('/install.sh', async (request, reply) => {
    const rawToken = (request.query as { token?: unknown } | undefined)?.token;
    if (typeof rawToken !== 'string' || !TOKEN_PATTERN.test(rawToken)) {
      return reply.code(400).type('text/plain; charset=utf-8').send('Missing or invalid install token.\n');
    }
    if (!nodes.validateRegistrationToken(rawToken)) {
      return reply.code(410).type('text/plain; charset=utf-8').send('Install token is invalid, used or expired.\n');
    }
    const script = renderInstallScript({
      masterUrl: getPublicBaseUrl(request, config),
      registrationToken: rawToken,
    });
    return reply
      .header('Cache-Control', 'no-store')
      .type('text/x-shellscript; charset=utf-8')
      .send(script);
  });

  app.get('/uninstall.sh', async (_request, reply) => {
    return reply
      .header('Cache-Control', 'no-store')
      .type('text/x-shellscript; charset=utf-8')
      .send(renderUninstallScript());
  });

  app.get<{ Params: { file: string } }>('/downloads/:file', async (request, reply) => {
    const file = request.params.file;
    if (!DOWNLOAD_FILE_PATTERN.test(file) || !file.startsWith(AGENT_DOWNLOAD_PREFIX)) {
      return reply.code(404).type('text/plain; charset=utf-8').send('Not found.\n');
    }
    const filePath = path.join(config.agent.binary_dir, file);
    if (!existsSync(filePath)) {
      return reply
        .code(404)
        .type('text/plain; charset=utf-8')
        .send('Agent binary is not available. Build it with "pnpm build:agent".\n');
    }
    const content = await readFile(filePath);
    return reply
      .header('Cache-Control', 'no-cache')
      .header('Content-Disposition', `attachment; filename="${file}"`)
      .type(file.endsWith('.sha256') ? 'text/plain; charset=utf-8' : 'application/octet-stream')
      .send(content);
  });
}
