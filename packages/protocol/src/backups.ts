import { z } from 'zod';

const TimestampSchema = z.number().int().nonnegative();

export const BackupRepositorySchema = z.object({
  id: z.string(),
  name: z.string(),
  endpoint: z.string(),
  region: z.string(),
  bucket: z.string(),
  prefix: z.string(),
  accessKeyId: z.string(),
  forcePathStyle: z.boolean(),
  hasSecretKey: z.boolean(),
  createdAt: TimestampSchema,
  updatedAt: TimestampSchema,
});
export type BackupRepository = z.infer<typeof BackupRepositorySchema>;

export const BackupRepositoryInputSchema = z.object({
  name: z.string().trim().min(1).max(60),
  endpoint: z.string().trim().min(1).max(500).regex(/^https?:\/\/[^\s]+$/i, 'Endpoint 必须是 http(s) 地址'),
  region: z.string().trim().min(1).max(64).default('us-east-1'),
  bucket: z.string().trim().min(1).max(120).regex(/^[a-z0-9][a-z0-9.-]{1,118}$/, 'Bucket 名称无效'),
  prefix: z.string().trim().max(200).default(''),
  accessKeyId: z.string().trim().min(1).max(200),
  secretKey: z.string().trim().max(500).optional().default(''),
  forcePathStyle: z.boolean().optional().default(true),
});
export type BackupRepositoryInput = z.infer<typeof BackupRepositoryInputSchema>;

export const BackupRecordSchema = z.object({
  id: z.string(),
  repositoryId: z.string(),
  name: z.string(),
  nodeId: z.string(),
  nodeName: z.string(),
  sourcePath: z.string(),
  objectKey: z.string(),
  size: z.number().int().nonnegative(),
  createdAt: TimestampSchema,
});
export type BackupRecord = z.infer<typeof BackupRecordSchema>;

export const CreateBackupRequestSchema = z.object({
  repositoryId: z.string().min(1).max(64),
  nodeId: z.string().min(1).max(128),
  path: z.string().trim().min(1).max(1000),
  name: z.string().trim().max(80).optional().default(''),
});
export type CreateBackupRequest = z.infer<typeof CreateBackupRequestSchema>;

export const BackupRepositoryTestSchema = z.object({
  ok: z.literal(true),
  output: z.string(),
});
export type BackupRepositoryTest = z.infer<typeof BackupRepositoryTestSchema>;
