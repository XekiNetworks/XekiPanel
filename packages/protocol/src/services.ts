import { z } from 'zod';

export const ServiceBackendSchema = z.enum(['openrc', 'none']);
export type ServiceBackend = z.infer<typeof ServiceBackendSchema>;

export const ServiceStatusSchema = z.enum([
  'started',
  'stopped',
  'starting',
  'stopping',
  'inactive',
  'crashed',
  'unknown',
]);
export type ServiceStatus = z.infer<typeof ServiceStatusSchema>;

export const ServiceSourceSchema = z.enum(['system', 'custom']);
export type ServiceSource = z.infer<typeof ServiceSourceSchema>;

export const ServiceRunlevelSchema = z.enum(['boot', 'default', 'nonetwork', 'single', 'sysinit', 'shutdown']);
export type ServiceRunlevel = z.infer<typeof ServiceRunlevelSchema>;

export const EditableRunlevelSchema = z.enum(['boot', 'default', 'nonetwork', 'single']);
export type EditableRunlevel = z.infer<typeof EditableRunlevelSchema>;

export const ServiceItemSchema = z.object({
  name: z.string().min(1).max(128),
  description: z.string().max(512),
  status: ServiceStatusSchema,
  source: ServiceSourceSchema,
  runlevels: z.array(ServiceRunlevelSchema),
  customName: z.string().max(64).nullable(),
});
export type ServiceItem = z.infer<typeof ServiceItemSchema>;

export const ServicesOverviewSchema = z.object({
  backend: ServiceBackendSchema,
  available: z.boolean(),
  reason: z.string().max(512),
  superviseDaemon: z.boolean(),
  services: z.array(ServiceItemSchema),
  total: z.number().int().nonnegative(),
});
export type ServicesOverview = z.infer<typeof ServicesOverviewSchema>;

export const ServiceNameSchema = z
  .string()
  .trim()
  .min(1)
  .max(128)
  .regex(/^[A-Za-z0-9_.@][A-Za-z0-9_.@-]*$/, 'invalid_service_name')
  .refine((value) => !value.includes('..'), 'invalid_service_name');
export type ServiceName = z.infer<typeof ServiceNameSchema>;

export const ServiceActionSchema = z.enum(['start', 'stop', 'restart']);
export type ServiceAction = z.infer<typeof ServiceActionSchema>;

export const ServiceActionRequestSchema = z.object({
  name: ServiceNameSchema,
  action: ServiceActionSchema,
});
export type ServiceActionRequest = z.infer<typeof ServiceActionRequestSchema>;

export const ServiceActionResultSchema = z.object({
  ok: z.literal(true),
  name: z.string(),
  action: ServiceActionSchema,
  output: z.string().max(8192),
});
export type ServiceActionResult = z.infer<typeof ServiceActionResultSchema>;

export const ServiceRunlevelsRequestSchema = z.object({
  name: ServiceNameSchema,
  runlevels: z.array(EditableRunlevelSchema).max(4),
});
export type ServiceRunlevelsRequest = z.infer<typeof ServiceRunlevelsRequestSchema>;

export const ServiceRunlevelsResultSchema = z.object({
  ok: z.literal(true),
  name: z.string(),
  runlevels: z.array(ServiceRunlevelSchema),
  output: z.string().max(8192),
});
export type ServiceRunlevelsResult = z.infer<typeof ServiceRunlevelsResultSchema>;

export const CustomServiceNameSchema = z
  .string()
  .trim()
  .regex(/^[a-z][a-z0-9-]{0,47}$/, 'invalid_custom_service_name')
  .refine((value) => !value.endsWith('-'), 'invalid_custom_service_name');
export type CustomServiceName = z.infer<typeof CustomServiceNameSchema>;

const EnvValueSchema = z.string().max(1024).refine((value) => !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\n\r]/.test(value), 'invalid_env_value');

export const CustomServiceDefinitionSchema = z.object({
  name: CustomServiceNameSchema,
  description: z.string().trim().max(200).default(''),
  command: z
    .string()
    .trim()
    .min(1)
    .max(1024)
    .regex(/^\//, 'command_must_be_absolute_path'),
  args: z
    .array(z.string().max(1024).refine((value) => !/[\u0000\n\r]/.test(value), 'invalid_arg'))
    .max(64)
    .default([]),
  workingDirectory: z
    .string()
    .trim()
    .max(1024)
    .refine((value) => value === '' || value.startsWith('/'), 'working_directory_must_be_absolute')
    .default(''),
  user: z
    .string()
    .trim()
    .min(1)
    .max(32)
    .regex(/^[a-z_][a-z0-9_-]*$/, 'invalid_user')
    .default('root'),
  environment: z
    .record(
      z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/, 'invalid_env_key'),
      EnvValueSchema,
    )
    .default({}),
  autoRestart: z.boolean().default(false),
  restartDelaySeconds: z.number().int().min(1).max(60).default(2),
});
export type CustomServiceDefinition = z.infer<typeof CustomServiceDefinitionSchema>;

export const CustomServiceResultSchema = z.object({
  definition: CustomServiceDefinitionSchema,
  serviceName: z.string().min(1).max(128),
  logPath: z.string().max(1024),
});
export type CustomServiceResult = z.infer<typeof CustomServiceResultSchema>;

export const CustomServiceLogsSchema = z.object({
  name: CustomServiceNameSchema,
  path: z.string().max(1024),
  content: z.string().max(600_000),
  sizeBytes: z.number().int().nonnegative(),
  truncated: z.boolean(),
});
export type CustomServiceLogs = z.infer<typeof CustomServiceLogsSchema>;

export const CustomServiceLogsQuerySchema = z.object({
  lines: z.coerce.number().int().min(1).max(2000).optional().default(200),
});

export const ServiceOkResultSchema = z.object({ ok: z.literal(true) });
export type ServiceOkResult = z.infer<typeof ServiceOkResultSchema>;
