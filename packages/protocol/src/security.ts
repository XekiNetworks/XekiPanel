import { z } from 'zod';

export const FirewallBackendSchema = z.enum(['ufw', 'firewalld', 'none']);
export type FirewallBackend = z.infer<typeof FirewallBackendSchema>;

export const FirewallRuleSchema = z.object({
  number: z.number().int(),
  action: z.enum(['allow', 'deny']),
  port: z.string(),
  protocol: z.string(),
  from: z.string(),
  raw: z.string(),
});
export type FirewallRule = z.infer<typeof FirewallRuleSchema>;

export const FirewallStatusSchema = z.object({
  backend: FirewallBackendSchema,
  available: z.boolean(),
  active: z.boolean(),
  defaultIncoming: z.string(),
  rules: z.array(FirewallRuleSchema),
  output: z.string(),
});
export type FirewallStatus = z.infer<typeof FirewallStatusSchema>;

export const FirewallRuleInputSchema = z.object({
  action: z.enum(['allow', 'deny']),
  port: z.string().trim().min(1).max(20).regex(/^[0-9]{1,5}(:[0-9]{1,5})?$/, '端口格式无效'),
  protocol: z.enum(['tcp', 'udp']).default('tcp'),
  from: z
    .string()
    .trim()
    .max(64)
    .regex(/^[0-9a-fA-F.:/]+$/, '来源地址格式无效')
    .optional()
    .default(''),
});
export type FirewallRuleInput = z.infer<typeof FirewallRuleInputSchema>;

export const FirewallToggleSchema = z.object({ enabled: z.boolean() });
export type FirewallToggle = z.infer<typeof FirewallToggleSchema>;

export const SshHardeningSchema = z.object({
  permitRootLogin: z.enum(['yes', 'no', 'prohibit-password', 'forced-commands-only']),
  passwordAuthentication: z.boolean(),
  pubkeyAuthentication: z.boolean(),
  permitEmptyPasswords: z.boolean(),
  maxAuthTries: z.number().int().min(1).max(10),
  loginGraceTime: z.number().int().min(10).max(600),
  x11Forwarding: z.boolean(),
});
export type SshHardening = z.infer<typeof SshHardeningSchema>;

export const SshStatusSchema = z.object({
  available: z.boolean(),
  applied: z.boolean(),
  configPath: z.string(),
  settings: SshHardeningSchema.nullable(),
  output: z.string(),
});
export type SshStatus = z.infer<typeof SshStatusSchema>;

export const SshApplyResultSchema = z.object({
  ok: z.literal(true),
  output: z.string(),
  settings: SshHardeningSchema,
});
export type SshApplyResult = z.infer<typeof SshApplyResultSchema>;
