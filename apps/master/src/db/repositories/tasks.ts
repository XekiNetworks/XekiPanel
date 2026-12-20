import type { TaskExecutionStatus, TaskKind, TaskTrigger } from '@xekipanel/protocol';
import type { Database } from '../database.js';

export interface TaskRow {
  id: string;
  node_id: string;
  name: string;
  kind: TaskKind;
  cron_expr: string;
  script: string;
  url: string;
  timeout_seconds: number;
  enabled: number;
  next_run_at: number | null;
  last_run_at: number | null;
  last_status: TaskExecutionStatus | null;
  created_at: number;
  updated_at: number;
}

export interface TaskExecutionRow {
  id: string;
  task_id: string;
  node_id: string;
  trigger: TaskTrigger;
  status: TaskExecutionStatus;
  exit_code: number | null;
  started_at: number;
  finished_at: number;
  duration_ms: number;
  output: string;
  error: string;
  truncated: number;
}

export class TaskRepository {
  constructor(private readonly db: Database) {}

  listByNode(nodeId: string): TaskRow[] {
    return this.db.all<TaskRow>('SELECT * FROM scheduled_tasks WHERE node_id = ? ORDER BY created_at ASC', [nodeId]);
  }

  listAllEnabled(): TaskRow[] {
    return this.db.all<TaskRow>('SELECT * FROM scheduled_tasks WHERE enabled = 1 ORDER BY created_at ASC');
  }

  findById(id: string): TaskRow | undefined {
    return this.db.get<TaskRow>('SELECT * FROM scheduled_tasks WHERE id = ?', [id]);
  }

  listDue(now: number): TaskRow[] {
    return this.db.all<TaskRow>(
      'SELECT * FROM scheduled_tasks WHERE enabled = 1 AND next_run_at IS NOT NULL AND next_run_at <= ? ORDER BY next_run_at ASC',
      [now],
    );
  }

  insert(row: TaskRow): void {
    this.db.run(
      `INSERT INTO scheduled_tasks
        (id, node_id, name, kind, cron_expr, script, url, timeout_seconds, enabled,
         next_run_at, last_run_at, last_status, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        row.id,
        row.node_id,
        row.name,
        row.kind,
        row.cron_expr,
        row.script,
        row.url,
        row.timeout_seconds,
        row.enabled,
        row.next_run_at,
        row.last_run_at,
        row.last_status,
        row.created_at,
        row.updated_at,
      ],
    );
  }

  update(row: TaskRow): void {
    this.db.run(
      `UPDATE scheduled_tasks
       SET name = ?, kind = ?, cron_expr = ?, script = ?, url = ?, timeout_seconds = ?, enabled = ?,
           next_run_at = ?, updated_at = ?
       WHERE id = ?`,
      [
        row.name,
        row.kind,
        row.cron_expr,
        row.script,
        row.url,
        row.timeout_seconds,
        row.enabled,
        row.next_run_at,
        row.updated_at,
        row.id,
      ],
    );
  }

  delete(id: string): void {
    this.db.run('DELETE FROM scheduled_tasks WHERE id = ?', [id]);
  }

  setNextRun(id: string, nextRunAt: number | null): void {
    this.db.run('UPDATE scheduled_tasks SET next_run_at = ? WHERE id = ?', [nextRunAt, id]);
  }

  recordExecution(execution: TaskExecutionRow, keepPerTask: number): void {
    this.db.transaction(() => {
      this.db.run(
        `INSERT INTO task_executions
          (id, task_id, node_id, trigger, status, exit_code, started_at, finished_at, duration_ms, output, error, truncated)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          execution.id,
          execution.task_id,
          execution.node_id,
          execution.trigger,
          execution.status,
          execution.exit_code,
          execution.started_at,
          execution.finished_at,
          execution.duration_ms,
          execution.output,
          execution.error,
          execution.truncated,
        ],
      );
      this.db.run('UPDATE scheduled_tasks SET last_run_at = ?, last_status = ? WHERE id = ?', [
        execution.finished_at,
        execution.status,
        execution.task_id,
      ]);
      // rowid preserves insertion order for executions that finish within the same millisecond.
      this.db.run(
        `DELETE FROM task_executions
         WHERE task_id = ? AND rowid NOT IN (
           SELECT rowid FROM task_executions WHERE task_id = ? ORDER BY rowid DESC LIMIT ?
         )`,
        [execution.task_id, execution.task_id, keepPerTask],
      );
    });
  }

  listExecutions(taskId: string, limit: number): TaskExecutionRow[] {
    return this.db.all<TaskExecutionRow>(
      'SELECT * FROM task_executions WHERE task_id = ? ORDER BY rowid DESC LIMIT ?',
      [taskId, limit],
    );
  }
}
