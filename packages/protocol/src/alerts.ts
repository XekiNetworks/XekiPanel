import { z } from 'zod';

const TimestampSchema = z.number().int().nonnegative();

export const AlertMetricSchema = z.enum([
  'cpuPercent',
  'memoryPercent',
  'diskPercent',
  'load1',
  'load5',
  'load15',
  'netRx',
  'netTx',
]);
export type AlertMetric = z.infer<typeof AlertMetricSchema>;

export const AlertMetricLabels: Record<AlertMetric, string> = {
  cpuPercent: 'CPU 使用率 (%)',
  memoryPercent: '内存使用率 (%)',
  diskPercent: '磁盘使用率 (%)',
  load1: '1 分钟负载',
  load5: '5 分钟负载',
  load15: '15 分钟负载',
  netRx: '入站速率 (B/s)',
  netTx: '出站速率 (B/s)',
};

export const AlertOperatorSchema = z.enum(['gt', 'gte', 'lt', 'lte']);
export type AlertOperator = z.infer<typeof AlertOperatorSchema>;

export const AlertSeveritySchema = z.enum(['info', 'warning', 'critical']);
export type AlertSeverity = z.infer<typeof AlertSeveritySchema>;

export const ALERT_OPERATOR_LABELS: Record<AlertOperator, string> = {
  gt: '>',
  gte: '≥',
  lt: '<',
  lte: '≤',
};

export const AlertRuleSchema = z.object({
  id: z.string(),
  name: z.string(),
  metric: AlertMetricSchema,
  operator: AlertOperatorSchema,
  threshold: z.number(),
  forSeconds: z.number().int().min(0).max(3600),
  severity: AlertSeveritySchema,
  nodeIds: z.array(z.string()),
  channelIds: z.array(z.string()),
  enabled: z.boolean(),
  createdAt: TimestampSchema,
  updatedAt: TimestampSchema,
});
export type AlertRule = z.infer<typeof AlertRuleSchema>;

export const AlertRuleInputSchema = z.object({
  name: z.string().trim().min(1).max(80),
  metric: AlertMetricSchema,
  operator: AlertOperatorSchema,
  threshold: z.number().finite(),
  forSeconds: z.number().int().min(0).max(3600).optional().default(0),
  severity: AlertSeveritySchema.optional().default('warning'),
  nodeIds: z.array(z.string().max(128)).max(200).optional().default([]),
  channelIds: z.array(z.string().max(64)).max(50).optional().default([]),
  enabled: z.boolean().optional().default(true),
});
export type AlertRuleInput = z.infer<typeof AlertRuleInputSchema>;

export const AlertChannelTypeSchema = z.enum(['webhook', 'dingtalk', 'feishu', 'wecom', 'email']);
export type AlertChannelType = z.infer<typeof AlertChannelTypeSchema>;

export const AlertChannelSchema = z.object({
  id: z.string(),
  name: z.string(),
  type: AlertChannelTypeSchema,
  config: z.record(z.string(), z.unknown()),
  enabled: z.boolean(),
  createdAt: TimestampSchema,
  updatedAt: TimestampSchema,
});
export type AlertChannel = z.infer<typeof AlertChannelSchema>;

export const AlertChannelInputSchema = z.object({
  name: z.string().trim().min(1).max(80),
  type: AlertChannelTypeSchema,
  config: z.record(z.string(), z.unknown()),
  enabled: z.boolean().optional().default(true),
});
export type AlertChannelInput = z.infer<typeof AlertChannelInputSchema>;

export const AlertSilenceSchema = z.object({
  id: z.string(),
  name: z.string(),
  startsAt: TimestampSchema,
  endsAt: TimestampSchema,
  ruleId: z.string().nullable(),
  nodeId: z.string().nullable(),
  metric: AlertMetricSchema.nullable(),
  createdAt: TimestampSchema,
});
export type AlertSilence = z.infer<typeof AlertSilenceSchema>;

export const AlertSilenceInputSchema = z
  .object({
    name: z.string().trim().min(1).max(80),
    startsAt: TimestampSchema,
    endsAt: TimestampSchema,
    ruleId: z.string().max(64).nullable().optional().default(null),
    nodeId: z.string().max(128).nullable().optional().default(null),
    metric: AlertMetricSchema.nullable().optional().default(null),
  })
  .refine((value) => value.endsAt > value.startsAt, { message: '结束时间必须晚于开始时间' });
export type AlertSilenceInput = z.infer<typeof AlertSilenceInputSchema>;

export const AlertEventSchema = z.object({
  id: z.string(),
  ruleId: z.string(),
  ruleName: z.string(),
  nodeId: z.string(),
  nodeName: z.string(),
  metric: AlertMetricSchema,
  operator: AlertOperatorSchema,
  threshold: z.number(),
  value: z.number(),
  severity: AlertSeveritySchema,
  status: z.enum(['firing', 'resolved']),
  message: z.string(),
  startedAt: TimestampSchema,
  resolvedAt: TimestampSchema.nullable(),
  notifiedAt: TimestampSchema.nullable(),
  notifyError: z.string(),
});
export type AlertEvent = z.infer<typeof AlertEventSchema>;

export const AlertStatusSchema = z.object({
  enabled: z.boolean(),
  evaluationIntervalSeconds: z.number().int(),
  activeEvents: z.number().int(),
});
export type AlertStatus = z.infer<typeof AlertStatusSchema>;
