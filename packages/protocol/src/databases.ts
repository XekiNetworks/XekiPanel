import { z } from 'zod';

const TimestampSchema = z.number().int().nonnegative();

export const DatabaseEngineSchema = z.enum(['mysql', 'mariadb', 'postgres', 'redis']);
export type DatabaseEngine = z.infer<typeof DatabaseEngineSchema>;

export const DatabaseKindSchema = z.enum(['docker', 'external']);
export type DatabaseKind = z.infer<typeof DatabaseKindSchema>;

export const DATABASE_ENGINE_LABELS: Record<DatabaseEngine, string> = {
  mysql: 'MySQL',
  mariadb: 'MariaDB',
  postgres: 'PostgreSQL',
  redis: 'Redis',
};

export const DATABASE_DEFAULT_PORTS: Record<DatabaseEngine, number> = {
  mysql: 3306,
  mariadb: 3306,
  postgres: 5432,
  redis: 6379,
};

export const DatabaseInstanceNameSchema = z
  .string()
  .trim()
  .min(2)
  .max(32)
  .regex(/^[a-z0-9][a-z0-9_-]{1,31}$/, '实例名仅允许小写字母、数字、短横线和下划线');

export const DatabaseIdentifierSchema = z
  .string()
  .trim()
  .min(1)
  .max(64)
  .regex(/^[A-Za-z_][A-Za-z0-9_]{0,63}$/, '名称仅允许字母、数字和下划线，且不能以数字开头');

export const DatabaseInstanceSchema = z.object({
  id: z.string(),
  nodeId: z.string(),
  name: z.string(),
  engine: DatabaseEngineSchema,
  kind: DatabaseKindSchema,
  host: z.string(),
  port: z.number().int().min(1).max(65535),
  username: z.string(),
  database: z.string(),
  containerId: z.string().nullable(),
  containerName: z.string().nullable(),
  createdAt: TimestampSchema,
  updatedAt: TimestampSchema,
});
export type DatabaseInstanceView = z.infer<typeof DatabaseInstanceSchema>;

export const CreateDockerDatabaseRequestSchema = z.object({
  name: DatabaseInstanceNameSchema,
  engine: DatabaseEngineSchema,
  port: z.number().int().min(1).max(65535),
  password: z.string().min(8).max(128).regex(/^[\x21-\x7e]+$/, '密码仅允许可见 ASCII 字符'),
  image: z
    .string()
    .trim()
    .max(200)
    .regex(/^[A-Za-z0-9._/:@-]+$/, '镜像名称无效')
    .optional()
    .default(''),
});
export type CreateDockerDatabaseRequest = z.infer<typeof CreateDockerDatabaseRequestSchema>;

export const CreateExternalDatabaseRequestSchema = z.object({
  name: DatabaseInstanceNameSchema,
  engine: DatabaseEngineSchema,
  host: z.string().trim().min(1).max(255).regex(/^[A-Za-z0-9.\-_:[\]]+$/, '主机地址无效'),
  port: z.number().int().min(1).max(65535),
  username: z.string().trim().min(1).max(64),
  password: z.string().max(256).optional().default(''),
  database: z.string().trim().max(64).optional().default(''),
});
export type CreateExternalDatabaseRequest = z.infer<typeof CreateExternalDatabaseRequestSchema>;

export const DatabaseConnectionTestSchema = z.object({
  ok: z.literal(true),
  version: z.string(),
  info: z.record(z.string(), z.string()).optional(),
});
export type DatabaseConnectionTest = z.infer<typeof DatabaseConnectionTestSchema>;

export const DatabaseInfoSchema = z.object({
  name: z.string(),
  sizeBytes: z.number().nullable(),
});
export type DatabaseInfo = z.infer<typeof DatabaseInfoSchema>;

export const DatabaseListResultSchema = z.object({
  items: z.array(DatabaseInfoSchema),
  supported: z.boolean(),
});
export type DatabaseListResult = z.infer<typeof DatabaseListResultSchema>;

export const DatabaseUserSchema = z.object({
  username: z.string(),
  host: z.string(),
});
export type DatabaseUser = z.infer<typeof DatabaseUserSchema>;

export const DatabaseUserListResultSchema = z.object({
  items: z.array(DatabaseUserSchema),
  supported: z.boolean(),
});
export type DatabaseUserListResult = z.infer<typeof DatabaseUserListResultSchema>;

export const CreateDatabaseRequestSchema = z.object({
  name: DatabaseIdentifierSchema,
});
export type CreateDatabaseRequest = z.infer<typeof CreateDatabaseRequestSchema>;

export const DatabaseUserPasswordSchema = z.string().min(6).max(128).regex(/^[\x21-\x7e]+$/, '密码仅允许可见 ASCII 字符');

export const CreateDatabaseUserRequestSchema = z.object({
  username: DatabaseIdentifierSchema,
  password: DatabaseUserPasswordSchema,
  host: z.string().trim().max(60).regex(/^[A-Za-z0-9.%_:-]*$/, '主机范围无效').optional().default(''),
  database: DatabaseIdentifierSchema,
});
export type CreateDatabaseUserRequest = z.infer<typeof CreateDatabaseUserRequestSchema>;

export const SetDatabaseUserPasswordRequestSchema = z.object({
  username: DatabaseIdentifierSchema,
  host: z.string().trim().max(60).regex(/^[A-Za-z0-9.%_:-]*$/, '主机范围无效').optional().default(''),
  password: DatabaseUserPasswordSchema,
});
export type SetDatabaseUserPasswordRequest = z.infer<typeof SetDatabaseUserPasswordRequestSchema>;

export const DropDatabaseUserRequestSchema = z.object({
  username: DatabaseIdentifierSchema,
  host: z.string().trim().max(60).regex(/^[A-Za-z0-9.%_:-]*$/, '主机范围无效').optional().default(''),
});
export type DropDatabaseUserRequest = z.infer<typeof DropDatabaseUserRequestSchema>;

export const DatabaseBackupSchema = z.object({
  name: z.string(),
  size: z.number().int().nonnegative(),
  createdAt: TimestampSchema,
});
export type DatabaseBackup = z.infer<typeof DatabaseBackupSchema>;

export const DatabaseBackupListResultSchema = z.object({
  items: z.array(DatabaseBackupSchema),
  supported: z.boolean(),
});
export type DatabaseBackupListResult = z.infer<typeof DatabaseBackupListResultSchema>;

export const CreateDatabaseBackupRequestSchema = z.object({
  database: DatabaseIdentifierSchema,
});
export type CreateDatabaseBackupRequest = z.infer<typeof CreateDatabaseBackupRequestSchema>;

export const DatabaseBackupChunkSchema = z.object({
  data: z.string(),
  eof: z.boolean(),
  size: z.number().int().nonnegative(),
});
export type DatabaseBackupChunk = z.infer<typeof DatabaseBackupChunkSchema>;
