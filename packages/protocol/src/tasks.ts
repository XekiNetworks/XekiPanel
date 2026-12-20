import { z } from 'zod';

const TimestampSchema = z.number().int().nonnegative();

export const TaskKindSchema = z.enum(['shell', 'url']);
export type TaskKind = z.infer<typeof TaskKindSchema>;

export const TaskExecutionStatusSchema = z.enum(['success', 'failed', 'timeout', 'skipped', 'error']);
export type TaskExecutionStatus = z.infer<typeof TaskExecutionStatusSchema>;

export const TaskTriggerSchema = z.enum(['schedule', 'manual']);
export type TaskTrigger = z.infer<typeof TaskTriggerSchema>;

export const CronExpressionSchema = z
  .string()
  .trim()
  .min(9)
  .max(100)
  .refine((value) => value.split(/\s+/).length === 5, 'cron must contain five fields');

export const TaskUrlSchema = z
  .string()
  .trim()
  .max(2048)
  .regex(/^https?:\/\/[^\s]+$/i, 'must be an http(s) URL');

export const ScheduledTaskSchema = z.object({
  id: z.string(),
  nodeId: z.string(),
  name: z.string(),
  kind: TaskKindSchema,
  cronExpr: z.string(),
  script: z.string(),
  url: z.string(),
  timeoutSeconds: z.number().int().min(1).max(3600),
  enabled: z.boolean(),
  nextRunAt: TimestampSchema.nullable(),
  lastRunAt: TimestampSchema.nullable(),
  lastStatus: TaskExecutionStatusSchema.nullable(),
  createdAt: TimestampSchema,
  updatedAt: TimestampSchema,
});
export type ScheduledTask = z.infer<typeof ScheduledTaskSchema>;

export const CreateTaskRequestSchema = z
  .object({
    name: z.string().trim().min(1).max(80),
    kind: TaskKindSchema,
    cronExpr: CronExpressionSchema,
    script: z.string().max(64_000).optional().default(''),
    url: z.string().trim().max(2048).optional().default(''),
    timeoutSeconds: z.number().int().min(1).max(3600).optional().default(60),
    enabled: z.boolean().optional().default(true),
  })
  .superRefine((value, ctx) => {
    if (value.kind === 'shell' && value.script.trim().length === 0) {
      ctx.addIssue({ code: 'custom', path: ['script'], message: 'shell script is required' });
    }
    if (value.kind === 'url' && !TaskUrlSchema.safeParse(value.url).success) {
      ctx.addIssue({ code: 'custom', path: ['url'], message: 'valid http(s) URL is required' });
    }
  });
export type CreateTaskRequest = z.infer<typeof CreateTaskRequestSchema>;

export const UpdateTaskRequestSchema = z
  .object({
    name: z.string().trim().min(1).max(80).optional(),
    kind: TaskKindSchema.optional(),
    cronExpr: CronExpressionSchema.optional(),
    script: z.string().max(64_000).optional(),
    url: z.string().trim().max(2048).optional(),
    timeoutSeconds: z.number().int().min(1).max(3600).optional(),
    enabled: z.boolean().optional(),
  })
  .refine((value) => Object.keys(value).length > 0, { message: 'empty_update' });
export type UpdateTaskRequest = z.infer<typeof UpdateTaskRequestSchema>;

export const TaskExecutionSchema = z.object({
  id: z.string(),
  taskId: z.string(),
  nodeId: z.string(),
  trigger: TaskTriggerSchema,
  status: TaskExecutionStatusSchema,
  exitCode: z.number().int().nullable(),
  startedAt: TimestampSchema,
  finishedAt: TimestampSchema,
  durationMs: z.number().int().nonnegative(),
  output: z.string(),
  error: z.string(),
  truncated: z.boolean(),
});
export type TaskExecution = z.infer<typeof TaskExecutionSchema>;

export const TaskRunParamsSchema = z.object({
  kind: TaskKindSchema,
  script: z.string().max(64_000).optional().default(''),
  url: z.string().max(2048).optional().default(''),
  timeoutSeconds: z.number().int().min(1).max(3600),
});
export type TaskRunParams = z.infer<typeof TaskRunParamsSchema>;

export const TaskRunResultSchema = z.object({
  exitCode: z.number().int(),
  timedOut: z.boolean(),
  durationMs: z.number().int().nonnegative(),
  output: z.string(),
  truncated: z.boolean(),
});
export type TaskRunResult = z.infer<typeof TaskRunResultSchema>;
