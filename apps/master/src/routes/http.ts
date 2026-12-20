import type { FastifyRequest } from 'fastify';
import type { MasterConfig } from '../config/index.js';
import { AppError } from '../errors.js';

const HOST_PATTERN = /^[A-Za-z0-9.\-:[\]]+$/;

export function getPublicBaseUrl(request: FastifyRequest, config: MasterConfig): string {
  if (config.server.public_url) return config.server.public_url;
  const host = request.headers.host;
  if (!host || !HOST_PATTERN.test(host)) {
    throw new AppError(400, 'public_url_required', '无法确定主控访问地址，请在配置中设置 server.public_url');
  }
  return `${request.protocol === 'https' ? 'https' : 'http'}://${host}`;
}

export function shellSingleQuote(value: string): string {
  return `'${value.replace(/'/g, `'"'"'`)}'`;
}
