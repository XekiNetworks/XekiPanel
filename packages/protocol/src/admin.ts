import { z } from 'zod';
import { UserRoleSchema } from './schemas.js';

const TimestampSchema = z.number().int().nonnegative();

export const UsernameSchema = z
  .string()
  .trim()
  .min(3)
  .max(32)
  .regex(/^[A-Za-z0-9_.-]{3,32}$/, '用户名需为 3–32 位字母、数字、下划线、点或短横线');

export const PasswordSchema = z.string().min(10).max(128);

export const CreateUserRequestSchema = z.object({
  username: UsernameSchema,
  password: PasswordSchema,
  role: UserRoleSchema.default('operator'),
});
export type CreateUserRequest = z.infer<typeof CreateUserRequestSchema>;

export const UpdateUserRequestSchema = z
  .object({
    role: UserRoleSchema.optional(),
    password: PasswordSchema.optional(),
    resetTotp: z.boolean().optional(),
  })
  .refine((value) => value.role !== undefined || value.password !== undefined || value.resetTotp === true, {
    message: 'empty_update',
  });
export type UpdateUserRequest = z.infer<typeof UpdateUserRequestSchema>;

export const TotpCodeSchema = z.string().trim().regex(/^\d{6}$/, '验证码为 6 位数字');

export const EnableTotpRequestSchema = z.object({ code: TotpCodeSchema });
export type EnableTotpRequest = z.infer<typeof EnableTotpRequestSchema>;

export const DisableTotpRequestSchema = z.object({ code: TotpCodeSchema });
export type DisableTotpRequest = z.infer<typeof DisableTotpRequestSchema>;

export const TotpSetupResultSchema = z.object({
  secret: z.string(),
  otpauthUrl: z.string(),
  qrDataUrl: z.string(),
});
export type TotpSetupResult = z.infer<typeof TotpSetupResultSchema>;

export const AuditLogSchema = z.object({
  id: z.string(),
  userId: z.string(),
  username: z.string(),
  role: z.string(),
  action: z.string(),
  method: z.string(),
  path: z.string(),
  statusCode: z.number().int(),
  ip: z.string(),
  nodeId: z.string().nullable(),
  createdAt: TimestampSchema,
});
export type AuditLog = z.infer<typeof AuditLogSchema>;

export const AuditLogQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(200).optional().default(50),
  offset: z.coerce.number().int().min(0).max(100000).optional().default(0),
  username: z.string().trim().max(64).optional().default(''),
  method: z.string().trim().max(16).optional().default(''),
  nodeId: z.string().trim().max(128).optional().default(''),
});
export type AuditLogQuery = z.infer<typeof AuditLogQuerySchema>;

export const UpdateAgentRequestSchema = z.object({
  nodeId: z.string().min(1).max(128),
  version: z.string().max(40).optional(),
});
export const UpdateAgentResultSchema = z.object({
  ok: z.literal(true),
  previousVersion: z.string(),
  version: z.string(),
});
export type UpdateAgentResult = z.infer<typeof UpdateAgentResultSchema>;
