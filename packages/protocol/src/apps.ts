import { z } from 'zod';

const TimestampSchema = z.number().int().nonnegative();

export const AppParamTypeSchema = z.enum(['string', 'number', 'port', 'password', 'path', 'select']);
export type AppParamType = z.infer<typeof AppParamTypeSchema>;

export const AppParamOptionSchema = z.object({
  label: z.string().min(1).max(80),
  value: z.string().max(256),
});

export const AppParamSchema = z
  .object({
    key: z.string().regex(/^[a-z][A-Za-z0-9_]{0,40}$/),
    label: z.string().min(1).max(80),
    type: AppParamTypeSchema,
    required: z.boolean().optional().default(false),
    default: z.union([z.string().max(512), z.number()]).optional(),
    options: z.array(AppParamOptionSchema).max(50).optional(),
    min: z.number().optional(),
    max: z.number().optional(),
    placeholder: z.string().max(120).optional(),
  })
  .superRefine((value, ctx) => {
    if (value.type === 'select' && (!value.options || value.options.length === 0)) {
      ctx.addIssue({ code: 'custom', path: ['options'], message: 'select 参数需要 options' });
    }
  });
export type AppParam = z.infer<typeof AppParamSchema>;

export const AppCatalogItemSchema = z.object({
  id: z.string().regex(/^[a-z0-9][a-z0-9-]{1,40}$/, '应用 ID 仅允许小写字母、数字和短横线'),
  name: z.string().min(1).max(60),
  category: z.string().min(1).max(30),
  version: z.string().min(1).max(30),
  description: z.string().max(200).optional().default(''),
  params: z.array(AppParamSchema).max(30).optional().default([]),
  compose: z.string().min(1).max(100_000),
});
export type AppCatalogItem = z.infer<typeof AppCatalogItemSchema>;

export const AppCatalogSchema = z.object({
  version: z.literal(1),
  updatedAt: z.string().max(60).optional(),
  apps: z.array(AppCatalogItemSchema).max(200),
});
export type AppCatalog = z.infer<typeof AppCatalogSchema>;

export const AppCatalogResponseSchema = z.object({
  source: z.enum(['local', 'remote']),
  loadedAt: TimestampSchema,
  apps: z.array(AppCatalogItemSchema),
});
export type AppCatalogResponse = z.infer<typeof AppCatalogResponseSchema>;

export const InstalledAppStatusSchema = z.enum(['running', 'partial', 'stopped', 'unknown']);
export type InstalledAppStatus = z.infer<typeof InstalledAppStatusSchema>;

export const InstalledAppSchema = z.object({
  id: z.string(),
  nodeId: z.string(),
  appId: z.string(),
  appName: z.string(),
  category: z.string(),
  projectName: z.string(),
  params: z.record(z.string(), z.union([z.string(), z.number()])),
  status: InstalledAppStatusSchema,
  createdAt: TimestampSchema,
  updatedAt: TimestampSchema,
});
export type InstalledApp = z.infer<typeof InstalledAppSchema>;

export const InstallAppRequestSchema = z.object({
  appId: z.string().regex(/^[a-z0-9][a-z0-9-]{1,40}$/, '应用 ID 无效'),
  params: z.record(z.string(), z.union([z.string().max(512), z.number()])).optional().default({}),
  projectName: z
    .string()
    .trim()
    .regex(/^[a-z0-9][a-z0-9_-]{0,62}$/, '项目名仅允许小写字母、数字、下划线和短横线')
    .optional(),
});
export type InstallAppRequest = z.infer<typeof InstallAppRequestSchema>;

export const InstalledAppsResultSchema = z.object({
  items: z.array(InstalledAppSchema),
});
export type InstalledAppsResult = z.infer<typeof InstalledAppsResultSchema>;
