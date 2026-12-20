import { afterEach, describe, expect, it, vi } from 'vitest';
import { SqliteDatabase } from '../src/db/database.js';
import { migrate } from '../src/db/migrate.js';
import { NodeRepository } from '../src/db/repositories/nodes.js';
import { TaskRepository } from '../src/db/repositories/tasks.js';
import { AppError, isAppError } from '../src/errors.js';
import { RealtimeBus } from '../src/realtime/bus.js';
import type { AgentGateway } from '../src/realtime/agent-gateway.js';
import type { NodeService } from '../src/services/node-service.js';
import { TaskService } from '../src/services/task-service.js';

interface FakeAgents {
  online: boolean;
  call: ReturnType<typeof vi.fn>;
  isOnline: ReturnType<typeof vi.fn>;
}

function setup(options: { online?: boolean } = {}) {
  const db = new SqliteDatabase(':memory:');
  migrate(db);
  const nodeRepo = new NodeRepository(db);
  nodeRepo.insert({
    id: 'node-1',
    name: 'node-1',
    hostname: 'node-1.local',
    groupName: '',
    region: '',
    tags: [],
    secretHash: 'a'.repeat(64),
    systemInfo: {
      hostname: 'node-1.local',
      os: 'Linux',
      kernel: '6.0',
      arch: 'amd64',
      cpuModel: 'Test CPU',
      cpuCores: 2,
      totalMemoryBytes: 1024,
      totalDiskBytes: 1024,
    },
    agentVersion: 'test',
    now: 1000,
  });
  const taskRepo = new TaskRepository(db);
  const bus = new RealtimeBus();
  const fakeAgents: FakeAgents = {
    online: options.online ?? true,
    call: vi.fn(),
    isOnline: vi.fn(() => fakeAgents.online),
  };
  const fakeNodes = {
    getNode: (id: string) => {
      const row = nodeRepo.findById(id);
      if (!row) throw new AppError(404, 'node_not_found', '节点不存在');
      return { id: row.id, name: row.name };
    },
  } as unknown as NodeService;
  const service = new TaskService(taskRepo, fakeNodes, fakeAgents as unknown as AgentGateway, bus, {
    schedulerIntervalSeconds: 10,
    executionHistoryLimit: 50,
  });
  return { db, taskRepo, bus, fakeAgents, service };
}

const shellInput = {
  name: 'echo task',
  kind: 'shell' as const,
  cronExpr: '*/5 * * * *',
  script: 'echo ok',
  url: '',
  timeoutSeconds: 30,
  enabled: true,
};

afterEach(() => {
  vi.useRealTimers();
});

describe('TaskService', () => {
  it('validates cron expressions and task content on create and update', () => {
    const { service } = setup();
    expect(() => service.createTask('node-1', { ...shellInput, cronExpr: '99 * * * *' })).toThrow(/0–59/);
    try {
      service.createTask('node-1', { ...shellInput, cronExpr: '99 * * * *' });
    } catch (error) {
      expect(isAppError(error) && error.code).toBe('invalid_cron');
    }
    expect(() => service.createTask('node-1', { ...shellInput, script: '   ' })).toThrow(/脚本不能为空/);
    expect(() =>
      service.createTask('node-1', { ...shellInput, kind: 'url', script: '', url: 'ftp://example.com' }),
    ).toThrow(/http\(s\) URL/);
    expect(() => service.createTask('missing-node', shellInput)).toThrow(/节点不存在/);

    const task = service.createTask('node-1', shellInput);
    expect(task.enabled).toBe(true);
    expect(task.nextRunAt).toBeTypeOf('number');
    expect(task.nextRunAt!).toBeGreaterThan(Date.now());

    const disabled = service.updateTask(task.id, { enabled: false });
    expect(disabled.enabled).toBe(false);
    expect(disabled.nextRunAt).toBeNull();
    expect(() => service.updateTask(task.id, { cronExpr: 'bad' })).toThrow();
    const withUrl = service.updateTask(task.id, { kind: 'url', url: 'https://example.com/health', enabled: true });
    expect(withUrl.kind).toBe('url');
    expect(withUrl.url).toBe('https://example.com/health');
    expect(withUrl.script).toBe('');
    service.deleteTask(task.id);
    expect(service.listTasks('node-1')).toHaveLength(0);
    expect(() => service.listExecutions(task.id)).toThrow(/不存在/);
  });

  it('runs tasks through the agent and records success, failure, timeout and offline outcomes', async () => {
    const { service, fakeAgents, bus } = setup();
    const task = service.createTask('node-1', shellInput);
    const progress: unknown[] = [];
    bus.on('task:progress', (event) => progress.push(event));

    fakeAgents.call.mockResolvedValueOnce({ exitCode: 0, timedOut: false, durationMs: 15, output: 'ok\n', truncated: false });
    const success = await service.runTask(task.id, 'manual');
    expect(success).toMatchObject({ status: 'success', exitCode: 0, output: 'ok\n', trigger: 'manual' });
    expect(fakeAgents.call).toHaveBeenCalledWith(
      'node-1',
      'tasks.run',
      { kind: 'shell', script: 'echo ok', url: '', timeoutSeconds: 30 },
      45_000,
    );
    expect(progress).toHaveLength(1);
    expect(progress[0]).toMatchObject({ taskId: task.id, nodeId: 'node-1', status: 'success' });

    fakeAgents.call.mockResolvedValueOnce({ exitCode: 2, timedOut: false, durationMs: 10, output: 'boom\n', truncated: false });
    expect((await service.runTask(task.id, 'manual')).status).toBe('failed');

    fakeAgents.call.mockResolvedValueOnce({ exitCode: 124, timedOut: true, durationMs: 30_000, output: 'timeout\n', truncated: true });
    expect(await service.runTask(task.id, 'manual')).toMatchObject({ status: 'timeout', exitCode: 124, truncated: true });

    fakeAgents.call.mockRejectedValueOnce(new AppError(504, 'agent_timeout', '节点响应超时'));
    const timedOut = await service.runTask(task.id, 'manual');
    expect(timedOut.status).toBe('timeout');
    expect(timedOut.exitCode).toBeNull();
    expect(timedOut.error).toContain('节点执行超时');

    fakeAgents.online = false;
    fakeAgents.call.mockClear();
    const offline = await service.runTask(task.id, 'manual');
    expect(offline.status).toBe('error');
    expect(offline.error).toBe('节点离线');
    expect(fakeAgents.call).not.toHaveBeenCalled();

    const executions = service.listExecutions(task.id);
    expect(executions).toHaveLength(5);
    expect(executions[0]?.status).toBe('error');
    expect(service.getTask(task.id).lastStatus).toBe('error');
  });

  it('rejects concurrent runs and deletion while a task is executing', async () => {
    const { service, fakeAgents } = setup();
    const task = service.createTask('node-1', shellInput);
    let resolveRun: (value: unknown) => void = () => undefined;
    fakeAgents.call.mockReturnValueOnce(new Promise((resolve) => { resolveRun = resolve; }));

    const running = service.runTask(task.id, 'manual');
    await expect(service.runTask(task.id, 'manual')).rejects.toMatchObject({ code: 'task_running' });
    expect(() => service.deleteTask(task.id)).toThrow(/正在执行/);
    resolveRun({ exitCode: 0, timedOut: false, durationMs: 5, output: 'done', truncated: false });
    expect((await running).status).toBe('success');
    service.deleteTask(task.id);
  });

  it('defers missed schedules at startup and fires due tasks from the scheduler tick', async () => {
    const { service, fakeAgents, taskRepo } = setup();
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 0, 15, 10, 0, 0));
    fakeAgents.call.mockResolvedValue({ exitCode: 0, timedOut: false, durationMs: 3, output: 'scheduled\n', truncated: false });

    const task = service.createTask('node-1', { ...shellInput, cronExpr: '* * * * *' });
    const firstRun = Date.UTC(2026, 0, 15, 10, 1, 0);
    // nextRunAt is computed in local time; assert it is exactly the next minute boundary.
    expect(new Date(task.nextRunAt!).getSeconds()).toBe(0);
    expect(task.nextRunAt!).toBeGreaterThan(Date.now());
    void firstRun;

    // Simulate a task whose scheduled time was missed while the master was down: startup must defer it.
    taskRepo.setNextRun(task.id, Date.now() - 60_000);
    service.startScheduler();
    expect(fakeAgents.call).not.toHaveBeenCalled();
    const deferred = service.getTask(task.id);
    expect(deferred.nextRunAt!).toBeGreaterThan(Date.now());
    expect(new Date(deferred.nextRunAt!).getSeconds()).toBe(0);

    const dueAt = deferred.nextRunAt!;
    vi.setSystemTime(dueAt + 500);
    await vi.advanceTimersByTimeAsync(10_000);
    for (let index = 0; index < 5; index += 1) await Promise.resolve();
    expect(fakeAgents.call).toHaveBeenCalledTimes(1);
    expect(fakeAgents.call.mock.calls[0]?.[1]).toBe('tasks.run');
    const scheduled = service.listExecutions(task.id);
    expect(scheduled).toHaveLength(1);
    expect(scheduled[0]).toMatchObject({ trigger: 'schedule', status: 'success', output: 'scheduled\n' });
    expect(service.getTask(task.id).nextRunAt).toBe(dueAt + 60_000);
    service.stopScheduler();
  });

  it('prunes execution history beyond the configured limit', async () => {
    const { service, fakeAgents, taskRepo } = setup();
    fakeAgents.call.mockResolvedValue({ exitCode: 0, timedOut: false, durationMs: 1, output: 'ok', truncated: false });
    const task = service.createTask('node-1', shellInput);
    for (let index = 0; index < 55; index += 1) {
      await service.runTask(task.id, 'manual');
    }
    expect(service.listExecutions(task.id, 200)).toHaveLength(50);
    expect(taskRepo.listExecutions(task.id, 200)).toHaveLength(50);
  });
});
