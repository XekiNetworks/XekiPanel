import { z } from 'zod';

export const BatchNodeIdsSchema = z.array(z.string().min(1).max(128)).min(1).max(200);
export type BatchNodeIds = z.infer<typeof BatchNodeIdsSchema>;

export const BatchExecuteRequestSchema = z.object({
  nodeIds: BatchNodeIdsSchema,
  script: z.string().trim().min(1).max(32_000),
  timeoutSeconds: z.number().int().min(1).max(1800).optional().default(60),
});
export type BatchExecuteRequest = z.infer<typeof BatchExecuteRequestSchema>;

export const BatchNodeResultSchema = z.object({
  nodeId: z.string(),
  nodeName: z.string(),
  ok: z.boolean(),
  exitCode: z.number().int().nullable(),
  durationMs: z.number().int().nonnegative(),
  output: z.string(),
  error: z.string(),
});
export type BatchNodeResult = z.infer<typeof BatchNodeResultSchema>;

export const BatchExecuteResultSchema = z.object({
  results: z.array(BatchNodeResultSchema),
});
export type BatchExecuteResult = z.infer<typeof BatchExecuteResultSchema>;

export const BatchDistributeRequestSchema = z.object({
  nodeIds: BatchNodeIdsSchema,
  targetDir: z.string().trim().min(1).max(1000).regex(/^\//, '目标目录必须是绝对路径'),
  filename: z.string().trim().min(1).max(255).regex(/^[^/\\\x00]+$/, '文件名无效'),
  contentBase64: z.string().min(1).max(8 * 1024 * 1024),
  overwrite: z.boolean().optional().default(false),
});
export type BatchDistributeRequest = z.infer<typeof BatchDistributeRequestSchema>;
