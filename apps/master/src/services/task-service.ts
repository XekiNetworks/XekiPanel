import { randomUUID } from 'node:crypto';
import {
  TaskRunResultSchema,
  type CreateTaskRequest,
  type ScheduledTask,
  type TaskExecution,
  type TaskExecutionStatus,
  type TaskKind,
  type TaskTrigger,
  type UpdateTaskRequest,
} from '@xekipanel/protocol';
import type { FastifyBaseLogger } from 'fastify';
import { AppError, isAppError } from '../errors.js';
import type { TaskExecutionRow, TaskRepository, TaskRow } from '../db/repositories/tasks.js';
import type { RealtimeBus } from '../realtime/bus.js';
import type { AgentGateway } from '../realtime/agent-gateway.js';
import { nextCron, parseCron } from '../utils/cron.js';
import type { NodeService } from './node-service.js';

export interface TaskServiceOptions {
  schedulerIntervalSeconds: number;
  executionHistoryLimit: number;
}

interface TaskConfig {
  kind: TaskKind;
  script: string;
  url: string;
}

function validateContent(config: TaskConfig): void {
  if (config.kind === 'shell') {
    if (config.script.trim().length === 0) throw new AppError(400, 'invalid_params', 'Shell 脚本不能为空');
    if (config.script.length > 64_000) throw new AppError(400, 'invalid_params', 'Shell 脚本不能超过 64000 字符');
    return;
  }
  let parsed: URL;
  try {
    parsed = new URL(config.url.trim());
  } catch {
    throw new AppError(400, 'invalid_params', '拨测地址必须是有效的 http(s) URL');
  }
  if ((parsed.protocol !== 'http:' && parsed.protocol !== 'https:') || !parsed.host) {
    throw new AppError(400, 'invalid_params', '拨测地址必须是有效的 http(s) URL');
  }
}

function nextRunAtOrThrow(cronExpr: string, from: Date): number {
  try {
    return nextCron(cronExpr, from);
  } catch (error) {
    throw new AppError(400, 'invalid_cron', error instanceof Error ? error.message : 'Cron 表达式无效');
  }
}

export class TaskService {
  private readonly running = new Set<string>();
  private timer?: NodeJS.Timeout;
  private ticking = false;

  constructor(
    private readonly repo: TaskRepository,
    private readonly nodes: NodeService,
    private readonly agents: AgentGateway,
    private readonly bus: RealtimeBus,
    private readonly options: TaskServiceOptions,
  ) {}

  private toView(row: TaskRow): ScheduledTask {
    return {
      id: row.id,
      nodeId: row.node_id,
      name: row.name,
      kind: row.kind,
      cronExpr: row.cron_expr,
      script: row.script,
      url: row.url,
      timeoutSeconds: row.timeout_seconds,
      enabled: row.enabled === 1,
      nextRunAt: row.next_run_at,
      lastRunAt: row.last_run_at,
      lastStatus: row.last_status,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  private toExecution(row: TaskExecutionRow): TaskExecution {
    return {
      id: row.id,
      taskId: row.task_id,
      nodeId: row.node_id,
      trigger: row.trigger,
      status: row.status,
      exitCode: row.exit_code,
      startedAt: row.started_at,
      finishedAt: row.finished_at,
      durationMs: row.duration_ms,
      output: row.output,
      error: row.error,
      truncated: row.truncated === 1,
    };
  }

  listTasks(nodeId: string): ScheduledTask[] {
    this.nodes.getNode(nodeId);
    return this.repo.listByNode(nodeId).map((row) => this.toView(row));
  }

  getTask(taskId: string): ScheduledTask {
    const row = this.repo.findById(taskId);
    if (!row) throw new AppError(404, 'task_not_found', '计划任务不存在');
    return this.toView(row);
  }

  createTask(nodeId: string, input: CreateTaskRequest): ScheduledTask {
    this.nodes.getNode(nodeId);
    try {
      parseCron(input.cronExpr);
    } catch (error) {
      throw new AppError(400, 'invalid_cron', error instanceof Error ? error.message : 'Cron 表达式无效');
    }
    validateContent(input);
    const now = Date.now();
    const row: TaskRow = {
      id: randomUUID(),
      node_id: nodeId,
      name: input.name,
      kind: input.kind,
      cron_expr: input.cronExpr,
      script: input.kind === 'shell' ? input.script : '',
      url: input.kind === 'url' ? input.url.trim() : '',
      timeout_seconds: input.timeoutSeconds,
      enabled: input.enabled ? 1 : 0,
      next_run_at: input.enabled ? nextRunAtOrThrow(input.cronExpr, new Date(now)) : null,
      last_run_at: null,
      last_status: null,
      created_at: now,
      updated_at: now,
    };
    this.repo.insert(row);
    return this.toView(row);
  }

  updateTask(taskId: string, input: UpdateTaskRequest): ScheduledTask {
    const existing = this.repo.findById(taskId);
    if (!existing) throw new AppError(404, 'task_not_found', '计划任务不存在');
    const now = Date.now();
    const merged: TaskRow = {
      ...existing,
      name: input.name ?? existing.name,
      kind: input.kind ?? existing.kind,
      cron_expr: input.cronExpr ?? existing.cron_expr,
      script: input.script ?? existing.script,
      url: input.url ?? existing.url,
      timeout_seconds: input.timeoutSeconds ?? existing.timeout_seconds,
      enabled: input.enabled === undefined ? existing.enabled : input.enabled ? 1 : 0,
      updated_at: now,
    };
    if (merged.kind === 'shell') merged.url = '';
    else merged.script = '';
    validateContent(merged);
    try {
      parseCron(merged.cron_expr);
    } catch (error) {
      throw new AppError(400, 'invalid_cron', error instanceof Error ? error.message : 'Cron 表达式无效');
    }
    merged.next_run_at = merged.enabled === 1 ? nextRunAtOrThrow(merged.cron_expr, new Date(now)) : null;
    this.repo.update(merged);
    return this.toView(merged);
  }

  deleteTask(taskId: string): void {
    if (!this.repo.findById(taskId)) throw new AppError(404, 'task_not_found', '计划任务不存在');
    if (this.running.has(taskId)) throw new AppError(409, 'task_running', '任务正在执行中，暂不能删除');
    this.repo.delete(taskId);
  }

  listExecutions(taskId: string, limit = 50): TaskExecution[] {
    if (!this.repo.findById(taskId)) throw new AppError(404, 'task_not_found', '计划任务不存在');
    const safeLimit = Math.min(200, Math.max(1, Math.trunc(limit)));
    return this.repo.listExecutions(taskId, safeLimit).map((row) => this.toExecution(row));
  }

  async runTask(taskId: string, trigger: TaskTrigger): Promise<TaskExecution> {
    const row = this.repo.findById(taskId);
    if (!row) throw new AppError(404, 'task_not_found', '计划任务不存在');
    if (this.running.has(taskId)) throw new AppError(409, 'task_running', '任务正在执行中');
    this.running.add(taskId);
    try {
      const startedAt = Date.now();
      let status: TaskExecutionStatus = 'error';
      let exitCode: number | null = null;
      let output = '';
      let error = '';
      let truncated = false;
      let durationMs = 0;

      try {
        if (!this.agents.isOnline(row.node_id)) {
          throw new AppError(503, 'node_offline', '节点离线');
        }
        const raw = await this.agents.call(
          row.node_id,
          'tasks.run',
          {
            kind: row.kind,
            script: row.script,
            url: row.url,
            timeoutSeconds: row.timeout_seconds,
          },
          (row.timeout_seconds + 15) * 1000,
        );
        const parsed = TaskRunResultSchema.safeParse(raw);
        if (!parsed.success) throw new AppError(502, 'invalid_agent_response', '节点返回了无效的任务结果');
        exitCode = parsed.data.exitCode;
        output = parsed.data.output;
        truncated = parsed.data.truncated;
        durationMs = parsed.data.durationMs;
        status = parsed.data.timedOut ? 'timeout' : exitCode === 0 ? 'success' : 'failed';
      } catch (caught) {
        error = caught instanceof Error ? caught.message : '任务执行失败';
        output = error;
        if (isAppError(caught) && caught.code === 'agent_timeout') {
          status = 'timeout';
          error = '节点执行超时，任务可能仍在运行';
        } else {
          status = 'error';
        }
      }

      const finishedAt = Date.now();
      if (durationMs <= 0) durationMs = Math.max(0, finishedAt - startedAt);
      const execution: TaskExecutionRow = {
        id: randomUUID(),
        task_id: row.id,
        node_id: row.node_id,
        trigger,
        status,
        exit_code: exitCode,
        started_at: startedAt,
        finished_at: finishedAt,
        duration_ms: durationMs,
        output: output.slice(0, 4_500_000),
        error: error.slice(0, 2000),
        truncated: truncated ? 1 : 0,
      };
      // A concurrently deleted task has no row left to reference; ignore the orphaned result.
      if (this.repo.findById(taskId)) {
        this.repo.recordExecution(execution, this.options.executionHistoryLimit);
      }
      this.bus.emit('task:progress', {
        taskId,
        nodeId: row.node_id,
        kind: row.kind,
        percent: 100,
        status: status === 'success' ? 'success' : 'failed',
        message: status === 'success' ? '执行成功' : error || `退出码 ${exitCode ?? '--'}`,
        ts: finishedAt,
      });
      return this.toExecution(execution);
    } finally {
      this.running.delete(taskId);
    }
  }

  private deferMissedSchedules(now: number): void {
    for (const row of this.repo.listAllEnabled()) {
      if (row.next_run_at !== null && row.next_run_at > now) continue;
      try {
        this.repo.setNextRun(row.id, nextCron(row.cron_expr, new Date(now)));
      } catch {
        this.repo.setNextRun(row.id, null);
      }
    }
  }

  startScheduler(logger?: FastifyBaseLogger): void {
    if (this.timer) return;
    const now = Date.now();
    this.deferMissedSchedules(now);
    const tick = () => {
      if (this.ticking) return;
      this.ticking = true;
      try {
        const current = Date.now();
        for (const row of this.repo.listDue(current)) {
          let next: number | null = null;
          try {
            next = nextCron(row.cron_expr, new Date(current));
          } catch (error) {
            logger?.warn({ err: error, taskId: row.id }, 'invalid cron expression; scheduler disabled task pick-up');
          }
          this.repo.setNextRun(row.id, next);
          if (next === null || this.running.has(row.id)) continue;
          void this.runTask(row.id, 'schedule').catch((error) => {
            logger?.error({ err: error, taskId: row.id }, 'scheduled task execution failed');
          });
        }
      } finally {
        this.ticking = false;
      }
    };
    tick();
    this.timer = setInterval(tick, this.options.schedulerIntervalSeconds * 1000);
    this.timer.unref();
  }

  stopScheduler(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
  }
}
