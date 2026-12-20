import type { FastifyInstance } from 'fastify';
import { BatchDistributeRequestSchema, BatchExecuteRequestSchema } from '@xekipanel/protocol';
import type { BatchService } from '../services/batch-service.js';
import { parseWith } from './util.js';

export function registerBatchRoutes(app: FastifyInstance, deps: { batch: BatchService }): void {
  app.post('/api/batch/execute', { preHandler: app.authenticate }, async (request) => {
    const input = parseWith(BatchExecuteRequestSchema, request.body ?? {}, '批量执行参数无效');
    return deps.batch.execute(input);
  });

  app.post(
    '/api/batch/distribute',
    { preHandler: app.authenticate, bodyLimit: 8 * 1024 * 1024 },
    async (request) => {
      const input = parseWith(BatchDistributeRequestSchema, request.body ?? {}, '文件分发参数无效');
      return deps.batch.distribute(input);
    },
  );
}
