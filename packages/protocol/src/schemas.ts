import { z } from 'zod';

const TimestampSchema = z.number().int().nonnegative();
const NonNegativeSchema = z.number().finite().nonnegative();
const PercentSchema = z.number().finite().min(0).max(100);
const IdSchema = z.string().min(1).max(128);
const SafeIdSchema = z.string().regex(/^[A-Za-z0-9_-]{8,96}$/, 'invalid_id');
const Base64Schema = z.string().regex(/^[A-Za-z0-9+/]*={0,2}$/, 'invalid_base64');

export const NodeStatusSchema = z.enum(['online', 'offline']);
export type NodeStatus = z.infer<typeof NodeStatusSchema>;

export const SystemInfoSchema = z.object({
  hostname: z.string().min(1).max(255),
  os: z.string().max(200),
  kernel: z.string().max(200),
  arch: z.string().max(32),
  cpuModel: z.string().max(300),
  cpuCores: z.number().int().min(1).max(4096),
  totalMemoryBytes: NonNegativeSchema,
  totalDiskBytes: NonNegativeSchema,
});
export type SystemInfo = z.infer<typeof SystemInfoSchema>;

export const NodeViewSchema = z.object({
  id: IdSchema,
  name: z.string().min(1).max(120),
  hostname: z.string().max(255),
  group: z.string().max(64),
  region: z.string().max(64),
  tags: z.array(z.string().max(32)),
  status: NodeStatusSchema,
  agentVersion: z.string().nullable(),
  lastSeenAt: TimestampSchema.nullable(),
  connectedAt: TimestampSchema.nullable(),
  createdAt: TimestampSchema,
  info: SystemInfoSchema.nullable(),
});
export type NodeView = z.infer<typeof NodeViewSchema>;

export const AgentAuthSchema = z.union([
  z.object({ registrationToken: z.string().min(16).max(256) }),
  z.object({ nodeId: IdSchema, secret: z.string().min(16).max(256) }),
]);
export type AgentAuth = z.infer<typeof AgentAuthSchema>;

export const RegisterPayloadSchema = z.object({
  systemInfo: SystemInfoSchema,
  name: z.string().trim().min(1).max(120).optional(),
  agentVersion: z.string().min(1).max(40),
});
export type RegisterPayload = z.infer<typeof RegisterPayloadSchema>;

export const RegisterAckSchema = z.discriminatedUnion('ok', [
  z.object({ ok: z.literal(true), nodeId: IdSchema, secret: z.string().min(16), node: NodeViewSchema }),
  z.object({ ok: z.literal(false), error: z.object({ code: z.string(), message: z.string() }) }),
]);
export type RegisterAck = z.infer<typeof RegisterAckSchema>;

export const HeartbeatSchema = z.object({
  ts: TimestampSchema.optional(),
  agentVersion: z.string().max(40).optional(),
  systemInfo: SystemInfoSchema.optional(),
});
export type Heartbeat = z.infer<typeof HeartbeatSchema>;

export const HeartbeatAckSchema = z.object({ ok: z.literal(true), ts: TimestampSchema });

export const MemoryMetricsSchema = z.object({
  totalBytes: NonNegativeSchema,
  usedBytes: NonNegativeSchema,
  availableBytes: NonNegativeSchema,
  cachedBytes: NonNegativeSchema,
  usagePercent: PercentSchema,
  swapTotalBytes: NonNegativeSchema,
  swapUsedBytes: NonNegativeSchema,
});

export const DiskMetricsSchema = z.object({
  mount: z.string().min(1).max(255),
  totalBytes: NonNegativeSchema,
  usedBytes: NonNegativeSchema,
  availableBytes: NonNegativeSchema,
  usagePercent: PercentSchema,
  readBytesPerSec: NonNegativeSchema,
  writeBytesPerSec: NonNegativeSchema,
  readIops: NonNegativeSchema,
  writeIops: NonNegativeSchema,
});

export const NetworkMetricsSchema = z.object({
  rxBytesPerSec: NonNegativeSchema,
  txBytesPerSec: NonNegativeSchema,
  rxTotalBytes: NonNegativeSchema,
  txTotalBytes: NonNegativeSchema,
});

export const TelemetryMetricsSchema = z.object({
  cpuPercent: PercentSchema,
  load1: NonNegativeSchema,
  load5: NonNegativeSchema,
  load15: NonNegativeSchema,
  memory: MemoryMetricsSchema,
  disk: DiskMetricsSchema,
  network: NetworkMetricsSchema,
  uptimeSeconds: NonNegativeSchema,
  processCount: z.number().int().nonnegative(),
});
export type TelemetryMetrics = z.infer<typeof TelemetryMetricsSchema>;

export const TelemetryUpdateSchema = z.object({
  nodeId: IdSchema,
  metrics: TelemetryMetricsSchema,
  receivedAt: TimestampSchema,
});
export type TelemetryUpdate = z.infer<typeof TelemetryUpdateSchema>;

export const TelemetryHistoryRangeSchema = z.enum(['15m', '1h', '6h', '24h', '7d']);
export type TelemetryHistoryRange = z.infer<typeof TelemetryHistoryRangeSchema>;

export const TelemetryPointSchema = z.object({
  ts: TimestampSchema,
  cpuPercent: PercentSchema,
  memoryPercent: PercentSchema,
  memoryUsedBytes: NonNegativeSchema,
  diskPercent: PercentSchema,
  diskReadBytesPerSec: NonNegativeSchema,
  diskWriteBytesPerSec: NonNegativeSchema,
  netRxBytesPerSec: NonNegativeSchema,
  netTxBytesPerSec: NonNegativeSchema,
  load1: NonNegativeSchema,
  load5: NonNegativeSchema,
  load15: NonNegativeSchema,
});
export type TelemetryPoint = z.infer<typeof TelemetryPointSchema>;

export const TelemetryHistorySchema = z.object({
  range: TelemetryHistoryRangeSchema,
  from: TimestampSchema,
  to: TimestampSchema,
  points: z.array(TelemetryPointSchema),
});

export const NodeStatusEventSchema = z.object({
  nodeId: IdSchema,
  status: NodeStatusSchema,
  at: TimestampSchema,
  node: NodeViewSchema.optional(),
});
export type NodeStatusEvent = z.infer<typeof NodeStatusEventSchema>;

export const ClientAuthSchema = z.object({ token: z.string().min(16) });
export type ClientAuth = z.infer<typeof ClientAuthSchema>;

export const NodeSnapshotSchema = z.object({
  nodes: z.array(NodeViewSchema),
  latest: z.record(z.string(), TelemetryUpdateSchema),
  serverTime: TimestampSchema,
});
export type NodeSnapshot = z.infer<typeof NodeSnapshotSchema>;

export const RpcRequestSchema = z.object({
  method: z.string().regex(/^[a-z][A-Za-z0-9_.]{1,79}$/, 'invalid_method'),
  params: z.unknown().optional(),
});
export type RpcRequest = z.infer<typeof RpcRequestSchema>;

export const RpcErrorSchema = z.object({ code: z.string(), message: z.string() });
export const RpcResponseSchema = z.discriminatedUnion('ok', [
  z.object({ ok: z.literal(true), data: z.unknown() }),
  z.object({ ok: z.literal(false), error: RpcErrorSchema }),
]);
export type RpcResponse = z.infer<typeof RpcResponseSchema>;

export const TaskProgressSchema = z.object({
  taskId: IdSchema,
  nodeId: IdSchema.optional(),
  kind: z.string().max(80).optional(),
  percent: PercentSchema,
  status: z.enum(['running', 'success', 'failed']),
  message: z.string().max(2000).optional(),
  ts: TimestampSchema,
});
export type TaskProgress = z.infer<typeof TaskProgressSchema>;

export const ProcessInfoSchema = z.object({
  pid: z.number().int().positive(),
  ppid: z.number().int().nonnegative(),
  name: z.string().max(256),
  user: z.string().max(128),
  state: z.string().max(8),
  cpuPercent: NonNegativeSchema,
  memoryPercent: PercentSchema,
  rssBytes: NonNegativeSchema,
  command: z.string().max(4096),
});
export type ProcessInfo = z.infer<typeof ProcessInfoSchema>;

export const ProcessListParamsSchema = z.object({
  query: z.string().trim().max(128).optional().default(''),
  limit: z.coerce.number().int().min(1).max(200).optional().default(50),
});
export type ProcessListParams = z.infer<typeof ProcessListParamsSchema>;

export const ProcessListResultSchema = z.object({
  items: z.array(ProcessInfoSchema),
  total: z.number().int().nonnegative(),
  limit: z.number().int().positive(),
});
export type ProcessListResult = z.infer<typeof ProcessListResultSchema>;

export const KillProcessParamsSchema = z.object({
  pid: z.number().int().min(2).max(4_194_304),
  signal: z.enum(['SIGTERM', 'SIGKILL', 'SIGINT', 'SIGHUP']).default('SIGTERM'),
});
export type KillProcessParams = z.infer<typeof KillProcessParamsSchema>;

export const PortInfoSchema = z.object({
  protocol: z.enum(['tcp', 'tcp6', 'udp', 'udp6']),
  address: z.string().max(64),
  port: z.number().int().min(1).max(65535),
  state: z.string().max(16),
  pid: z.number().int().positive().nullable(),
  process: z.string().max(256).nullable(),
});
export type PortInfo = z.infer<typeof PortInfoSchema>;

export const PortListResultSchema = z.object({
  items: z.array(PortInfoSchema),
  total: z.number().int().nonnegative(),
});
export type PortListResult = z.infer<typeof PortListResultSchema>;

export const PtyOpenFromClientSchema = z.object({
  sessionId: SafeIdSchema,
  nodeId: IdSchema,
  cols: z.number().int().min(20).max(500).default(100),
  rows: z.number().int().min(5).max(200).default(30),
  // When present the agent attaches to a TTY exec inside this Docker container instead of the host shell.
  containerId: SafeIdSchema.optional(),
});
export type PtyOpenFromClient = z.infer<typeof PtyOpenFromClientSchema>;

export const PtyOpenToAgentSchema = z.object({
  sessionId: SafeIdSchema,
  cols: z.number().int().min(20).max(500),
  rows: z.number().int().min(5).max(200),
  containerId: SafeIdSchema.optional(),
});

export const PtyOpenAckSchema = z.discriminatedUnion('ok', [
  z.object({ ok: z.literal(true) }),
  z.object({ ok: z.literal(false), error: RpcErrorSchema }),
]);
export type PtyOpenAck = z.infer<typeof PtyOpenAckSchema>;

export const PtyInputSchema = z.object({
  sessionId: SafeIdSchema,
  data: Base64Schema.max(90_000),
});
export type PtyInput = z.infer<typeof PtyInputSchema>;

export const PtyResizeSchema = z.object({
  sessionId: SafeIdSchema,
  cols: z.number().int().min(20).max(500),
  rows: z.number().int().min(5).max(200),
});
export type PtyResize = z.infer<typeof PtyResizeSchema>;

export const PtyCloseSchema = z.object({ sessionId: SafeIdSchema });
export type PtyClose = z.infer<typeof PtyCloseSchema>;

export const PtyDataSchema = z.object({
  sessionId: SafeIdSchema,
  data: Base64Schema.max(400_000),
});
export type PtyData = z.infer<typeof PtyDataSchema>;

export const PtyExitSchema = z.object({
  sessionId: SafeIdSchema,
  exitCode: z.number().int().min(-1).max(255),
  signal: z.string().max(32).optional(),
});
export type PtyExit = z.infer<typeof PtyExitSchema>;

export const PtyErrorSchema = z.object({
  sessionId: SafeIdSchema,
  code: z.string().max(64),
  message: z.string().max(500),
});
export type PtyError = z.infer<typeof PtyErrorSchema>;

export const LogSourceSchema = z.enum(['container']);
export type LogSource = z.infer<typeof LogSourceSchema>;

export const LogStreamStartSchema = z.object({
  streamId: SafeIdSchema,
  nodeId: IdSchema,
  source: LogSourceSchema,
  target: IdSchema,
  tail: z.number().int().min(1).max(5000).default(200),
});
export type LogStreamStart = z.infer<typeof LogStreamStartSchema>;

export const LogStreamOpenToAgentSchema = z.object({
  streamId: SafeIdSchema,
  source: LogSourceSchema,
  target: IdSchema,
  tail: z.number().int().min(1).max(5000),
});
export type LogStreamOpenToAgent = z.infer<typeof LogStreamOpenToAgentSchema>;

export const LogStreamOpenAckSchema = z.discriminatedUnion('ok', [
  z.object({ ok: z.literal(true) }),
  z.object({ ok: z.literal(false), error: RpcErrorSchema }),
]);
export type LogStreamOpenAck = z.infer<typeof LogStreamOpenAckSchema>;

export const LogStreamCloseSchema = z.object({ streamId: SafeIdSchema });
export type LogStreamClose = z.infer<typeof LogStreamCloseSchema>;

export const LogStreamDataSchema = z.object({
  streamId: SafeIdSchema,
  stream: z.enum(['stdout', 'stderr']),
  data: Base64Schema.max(400_000),
});
export type LogStreamData = z.infer<typeof LogStreamDataSchema>;

export const LogStreamEndSchema = z.object({
  streamId: SafeIdSchema,
  reason: z.string().max(120),
});
export type LogStreamEnd = z.infer<typeof LogStreamEndSchema>;

export const LogStreamErrorSchema = z.object({
  streamId: SafeIdSchema,
  code: z.string().max(64),
  message: z.string().max(500),
});
export type LogStreamError = z.infer<typeof LogStreamErrorSchema>;

export const UserRoleSchema = z.enum(['admin', 'operator', 'viewer']);
export type UserRole = z.infer<typeof UserRoleSchema>;

export const LoginSchema = z.object({
  username: z.string().trim().min(1).max(64),
  password: z.string().min(1).max(256),
  totp: z.string().trim().regex(/^\d{6}$/).optional(),
});
export type LoginInput = z.infer<typeof LoginSchema>;

export const UserViewSchema = z.object({
  id: z.string(),
  username: z.string(),
  role: UserRoleSchema,
  totpEnabled: z.boolean(),
  createdAt: TimestampSchema,
});
export type UserView = z.infer<typeof UserViewSchema>;

export const CreateRegistrationTokenSchema = z.object({
  name: z.string().trim().max(120).optional().default(''),
  group: z.string().trim().max(64).optional().default(''),
  region: z.string().trim().max(64).optional().default(''),
  tags: z.array(z.string().trim().min(1).max(32)).max(12).optional().default([]),
  ttlMinutes: z.number().int().min(5).max(1440).optional(),
});
export type CreateRegistrationTokenInput = z.infer<typeof CreateRegistrationTokenSchema>;

export const RegistrationTokenCreatedSchema = z.object({
  id: z.string(),
  token: z.string(),
  expiresAt: TimestampSchema,
  installCommand: z.string(),
  uninstallCommand: z.string(),
  installScriptUrl: z.string(),
});
export type RegistrationTokenCreated = z.infer<typeof RegistrationTokenCreatedSchema>;

export const UpdateNodeSchema = z
  .object({
    name: z.string().trim().min(1).max(120).optional(),
    group: z.string().trim().max(64).optional(),
    region: z.string().trim().max(64).optional(),
    tags: z.array(z.string().trim().min(1).max(32)).max(12).optional(),
  })
  .refine((value) => Object.keys(value).length > 0, { message: 'empty_update' });
export type UpdateNodeInput = z.infer<typeof UpdateNodeSchema>;
