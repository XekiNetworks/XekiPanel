import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { CreateTaskRequestSchema, UpdateTaskRequestSchema } from '@xekipanel/protocol';
import type { TaskService } from '../services/task-service.js';
import { parseQuery, parseWith } from './util.js';

const ExecutionQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(200).optional().default(50),
});

export function registerTaskRoutes(app: FastifyInstance, deps: { tasks: TaskService }): void {
  const { tasks } = deps;

  app.get<{ Params: { nodeId: string } }>(
    '/api/nodes/:nodeId/tasks',
    { preHandler: app.authenticate },
    async (request) => ({ tasks: tasks.listTasks(request.params.nodeId) }),
  );

  app.post<{ Params: { nodeId: string } }>(
    '/api/nodes/:nodeId/tasks',
    { preHandler: app.authenticate },
    async (request) => {
      const input = parseWith(CreateTaskRequestSchema, request.body, '计划任务参数无效');
      return { task: tasks.createTask(request.params.nodeId, input) };
    },
  );

  app.patch<{ Params: { taskId: string } }>(
    '/api/tasks/:taskId',
    { preHandler: app.authenticate },
    async (request) => {
      const input = parseWith(UpdateTaskRequestSchema, request.body, '计划任务参数无效');
      return { task: tasks.updateTask(request.params.taskId, input) };
    },
  );

  app.delete<{ Params: { taskId: string } }>(
    '/api/tasks/:taskId',
    { preHandler: app.authenticate },
    async (request) => {
      tasks.deleteTask(request.params.taskId);
      return { ok: true };
    },
  );

  app.post<{ Params: { taskId: string } }>(
    '/api/tasks/:taskId/run',
    { preHandler: app.authenticate },
    async (request) => ({ execution: await tasks.runTask(request.params.taskId, 'manual') }),
  );

  app.get<{ Params: { taskId: string } }>(
    '/api/tasks/:taskId/executions',
    { preHandler: app.authenticate },
    async (request) => {
      const query = parseQuery(ExecutionQuerySchema, request.query, '执行记录查询参数无效');
      return { executions: tasks.listExecutions(request.params.taskId, query.limit) };
    },
  );
}
