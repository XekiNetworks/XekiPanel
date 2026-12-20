import { z } from 'zod';

const TimestampSchema = z.number().int().nonnegative();

export const WebEngineSchema = z.enum(['nginx', 'openresty', 'caddy']);
export type WebEngine = z.infer<typeof WebEngineSchema>;

export const SiteTypeSchema = z.enum(['static', 'proxy']);
export type SiteType = z.infer<typeof SiteTypeSchema>;

export const SiteStatusSchema = z.enum(['pending', 'applied', 'error', 'disabled']);
export type SiteStatus = z.infer<typeof SiteStatusSchema>;

export const SiteDomainSchema = z
  .string()
  .trim()
  .toLowerCase()
  .min(4)
  .max(253)
  .regex(
    /^(\*\.)?([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/,
    '域名格式无效',
  );

export const SiteNameSchema = z
  .string()
  .trim()
  .min(2)
  .max(50)
  .regex(/^[a-z0-9][a-z0-9_-]{1,49}$/, '站点名仅允许小写字母、数字、短横线和下划线');

export const SiteRootSchema = z
  .string()
  .trim()
  .min(1)
  .max(400)
  .regex(/^\/var\/www(\/[A-Za-z0-9._-]+)*$/, '静态目录必须位于 /var/www 下');

export const SiteUpstreamSchema = z
  .string()
  .trim()
  .min(1)
  .max(500)
  .regex(/^https?:\/\/[A-Za-z0-9.\-_[\]@:]+(\/[A-Za-z0-9._~\-/%!$&'()*+,;=:@]*)?$/, '上游地址必须是 http(s) URL');

export const SiteSchema = z.object({
  id: z.string(),
  nodeId: z.string(),
  name: z.string(),
  domains: z.array(z.string()),
  type: SiteTypeSchema,
  root: z.string(),
  upstream: z.string(),
  ssl: z.boolean(),
  certificateId: z.string().nullable(),
  enabled: z.boolean(),
  status: SiteStatusSchema,
  lastError: z.string(),
  createdAt: TimestampSchema,
  updatedAt: TimestampSchema,
});
export type Site = z.infer<typeof SiteSchema>;

export const CreateSiteRequestSchema = z
  .object({
    name: SiteNameSchema,
    domains: z.array(SiteDomainSchema).min(1).max(50),
    type: SiteTypeSchema,
    root: z.string().trim().max(400).optional().default(''),
    upstream: z.string().trim().max(500).optional().default(''),
    ssl: z.boolean().optional().default(false),
    certificateId: z.string().trim().max(100).nullable().optional().default(null),
  })
  .superRefine((value, ctx) => {
    if (value.type === 'static' && value.root.length > 0 && !SiteRootSchema.safeParse(value.root).success) {
      ctx.addIssue({ code: 'custom', path: ['root'], message: '静态目录必须位于 /var/www 下' });
    }
    if (value.type === 'proxy' && !SiteUpstreamSchema.safeParse(value.upstream).success) {
      ctx.addIssue({ code: 'custom', path: ['upstream'], message: '上游地址必须是有效的 http(s) URL' });
    }
    if (value.ssl && !value.certificateId) {
      ctx.addIssue({ code: 'custom', path: ['certificateId'], message: '开启 HTTPS 需要选择证书' });
    }
  });
export type CreateSiteRequest = z.infer<typeof CreateSiteRequestSchema>;

export const SiteRuntimeSchema = z.object({
  engine: WebEngineSchema,
  installed: z.boolean(),
  running: z.boolean(),
  httpPort: z.number().int(),
  httpsPort: z.number().int(),
  image: z.string(),
});
export type SiteRuntime = z.infer<typeof SiteRuntimeSchema>;

export const SiteActionResultSchema = z.object({
  ok: z.literal(true),
  output: z.string().default(''),
});
export type SiteActionResult = z.infer<typeof SiteActionResultSchema>;

export const SiteCertificatePayloadSchema = z.object({
  id: z.string().min(1).max(100),
  certPem: z.string().min(1),
  keyPem: z.string().min(1),
});
export type SiteCertificatePayload = z.infer<typeof SiteCertificatePayloadSchema>;

export const SiteApplySiteSchema = z.object({
  id: z.string().min(1).max(100),
  name: z.string().min(1).max(100),
  domains: z.array(SiteDomainSchema).min(1),
  type: SiteTypeSchema,
  root: z.string(),
  upstream: z.string(),
  ssl: z.boolean(),
});
export type SiteApplySite = z.infer<typeof SiteApplySiteSchema>;

export const SiteApplyRequestSchema = z.object({
  site: SiteApplySiteSchema,
  certificate: SiteCertificatePayloadSchema.nullable(),
});
export type SiteApplyRequest = z.infer<typeof SiteApplyRequestSchema>;
