import { z } from 'zod';

const TimestampSchema = z.number().int().nonnegative();
const NonNegativeSchema = z.number().finite().nonnegative();
const PercentSchema = z.number().finite().min(0).max(100);

export const DockerResourceIdSchema = z
  .string()
  .min(1)
  .max(128)
  .regex(/^[A-Za-z0-9][A-Za-z0-9_.-]*$/, 'invalid_docker_id');

export const DockerContainerStatsSchema = z.object({
  cpuPercent: PercentSchema,
  memoryUsageBytes: NonNegativeSchema,
  memoryLimitBytes: NonNegativeSchema,
  memoryPercent: PercentSchema,
  pids: z.number().int().nonnegative(),
  networkRxBytes: NonNegativeSchema,
  networkTxBytes: NonNegativeSchema,
  blockReadBytes: NonNegativeSchema,
  blockWriteBytes: NonNegativeSchema,
  collectedAt: TimestampSchema,
});
export type DockerContainerStats = z.infer<typeof DockerContainerStatsSchema>;

export const DockerContainerPortSchema = z.object({
  ip: z.string().optional().default(''),
  privatePort: z.number().int().min(1).max(65535),
  publicPort: z.number().int().min(1).max(65535).nullable().optional(),
  type: z.string(),
});
export type DockerContainerPort = z.infer<typeof DockerContainerPortSchema>;

export const DockerContainerSchema = z.object({
  id: z.string(),
  name: z.string(),
  image: z.string(),
  imageId: z.string(),
  command: z.string(),
  state: z.string(),
  status: z.string(),
  created: TimestampSchema,
  ports: z.array(DockerContainerPortSchema),
  labels: z.record(z.string(), z.string()),
  composeProject: z.string().nullable().optional(),
  composeService: z.string().nullable().optional(),
  stats: DockerContainerStatsSchema.nullable().optional(),
});
export type DockerContainer = z.infer<typeof DockerContainerSchema>;

export const DockerContainerListResultSchema = z.object({
  items: z.array(DockerContainerSchema),
  total: z.number().int().nonnegative(),
});
export type DockerContainerListResult = z.infer<typeof DockerContainerListResultSchema>;

export const DockerContainerIdRequestSchema = z.object({ id: DockerResourceIdSchema });
export type DockerContainerIdRequest = z.infer<typeof DockerContainerIdRequestSchema>;

export const DockerContainerRemoveRequestSchema = z.object({
  id: DockerResourceIdSchema,
  force: z.boolean().optional().default(false),
});
export type DockerContainerRemoveRequest = z.infer<typeof DockerContainerRemoveRequestSchema>;

export const DockerRestartPolicySchema = z.enum(['no', 'on-failure', 'always', 'unless-stopped']);

export const DockerContainerCreateRequestSchema = z.object({
  name: z
    .string()
    .trim()
    .max(128)
    .regex(/^([A-Za-z0-9][A-Za-z0-9_.-]*)?$/, 'invalid_container_name')
    .optional()
    .default(''),
  image: z.string().trim().min(1).max(512),
  command: z.string().max(4096).optional().default(''),
  env: z.array(z.string().min(1).max(2048)).max(128).optional().default([]),
  ports: z.array(z.string().min(1).max(128)).max(64).optional().default([]),
  binds: z.array(z.string().min(1).max(1024)).max(64).optional().default([]),
  restartPolicy: DockerRestartPolicySchema.optional().default('unless-stopped'),
  network: z.string().trim().max(128).optional().default(''),
  labels: z.record(z.string().max(128), z.string().max(512)).optional().default({}),
});
export type DockerContainerCreateRequest = z.infer<typeof DockerContainerCreateRequestSchema>;

export const DockerContainerCreatedSchema = z.object({ id: z.string() });
export type DockerContainerCreated = z.infer<typeof DockerContainerCreatedSchema>;

export const DockerImageSchema = z.object({
  id: z.string(),
  repoTags: z.array(z.string()),
  size: NonNegativeSchema,
  createdAt: TimestampSchema,
  containers: z.number().int(),
});
export type DockerImage = z.infer<typeof DockerImageSchema>;

export const DockerImageListResultSchema = z.object({
  items: z.array(DockerImageSchema),
  total: z.number().int().nonnegative(),
});
export type DockerImageListResult = z.infer<typeof DockerImageListResultSchema>;

export const DockerImagePullRequestSchema = z.object({ ref: z.string().trim().min(1).max(512) });
export type DockerImagePullRequest = z.infer<typeof DockerImagePullRequestSchema>;

export const DockerImageRemoveRequestSchema = z.object({
  id: z.string().min(1).max(512),
  force: z.boolean().optional().default(false),
});
export type DockerImageRemoveRequest = z.infer<typeof DockerImageRemoveRequestSchema>;

export const DockerNetworkSchema = z.object({
  id: z.string(),
  name: z.string(),
  driver: z.string(),
  scope: z.string(),
  internal: z.boolean(),
  attachable: z.boolean(),
  containers: z.number().int().nonnegative(),
  created: TimestampSchema,
});
export type DockerNetwork = z.infer<typeof DockerNetworkSchema>;

export const DockerNetworkListResultSchema = z.object({
  items: z.array(DockerNetworkSchema),
  total: z.number().int().nonnegative(),
});
export type DockerNetworkListResult = z.infer<typeof DockerNetworkListResultSchema>;

export const DockerNetworkCreateRequestSchema = z.object({
  name: DockerResourceIdSchema,
  driver: z.enum(['bridge', 'overlay', 'macvlan', 'ipvlan']).optional().default('bridge'),
  internal: z.boolean().optional().default(false),
});
export type DockerNetworkCreateRequest = z.infer<typeof DockerNetworkCreateRequestSchema>;

export const DockerNetworkRemoveRequestSchema = z.object({ id: DockerResourceIdSchema });
export type DockerNetworkRemoveRequest = z.infer<typeof DockerNetworkRemoveRequestSchema>;

export const DockerVolumeSchema = z.object({
  name: z.string(),
  driver: z.string(),
  mountpoint: z.string(),
  createdAt: z.string(),
  labels: z.record(z.string(), z.string()).optional().default({}),
});
export type DockerVolume = z.infer<typeof DockerVolumeSchema>;

export const DockerVolumeListResultSchema = z.object({
  items: z.array(DockerVolumeSchema),
  total: z.number().int().nonnegative(),
});
export type DockerVolumeListResult = z.infer<typeof DockerVolumeListResultSchema>;

export const DockerVolumeCreateRequestSchema = z.object({
  name: DockerResourceIdSchema,
  driver: z.string().trim().max(64).optional().default('local'),
});
export type DockerVolumeCreateRequest = z.infer<typeof DockerVolumeCreateRequestSchema>;

export const DockerVolumeRemoveRequestSchema = z.object({
  name: DockerResourceIdSchema,
  force: z.boolean().optional().default(false),
});
export type DockerVolumeRemoveRequest = z.infer<typeof DockerVolumeRemoveRequestSchema>;

export const DockerComposeProjectSchema = z.object({
  name: z.string(),
  status: z.enum(['running', 'partial', 'stopped']),
  services: z.array(
    z.object({
      name: z.string(),
      containerId: z.string(),
      state: z.string(),
      status: z.string(),
    }),
  ),
  configFile: z.string(),
  workingDir: z.string(),
});
export type DockerComposeProject = z.infer<typeof DockerComposeProjectSchema>;

export const DockerComposeListResultSchema = z.object({
  items: z.array(DockerComposeProjectSchema),
  total: z.number().int().nonnegative(),
});
export type DockerComposeListResult = z.infer<typeof DockerComposeListResultSchema>;

export const DockerComposeNameSchema = z
  .string()
  .trim()
  .regex(/^[a-z0-9][a-z0-9_-]{0,62}$/, 'invalid_compose_name');

export const DockerComposeDeployRequestSchema = z.object({
  name: DockerComposeNameSchema,
  content: z.string().min(1).max(200_000),
});
export type DockerComposeDeployRequest = z.infer<typeof DockerComposeDeployRequestSchema>;

export const DockerComposeActionRequestSchema = z.object({ name: DockerComposeNameSchema });
export type DockerComposeActionRequest = z.infer<typeof DockerComposeActionRequestSchema>;

export const DockerComposeActionResultSchema = z.object({
  ok: z.boolean(),
  output: z.string(),
});
export type DockerComposeActionResult = z.infer<typeof DockerComposeActionResultSchema>;
