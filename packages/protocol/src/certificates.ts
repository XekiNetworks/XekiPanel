import { z } from 'zod';
import { SiteDomainSchema } from './sites.js';

const TimestampSchema = z.number().int().nonnegative();

export const CertificateMethodSchema = z.enum(['http-01', 'dns-01', 'upload']);
export type CertificateMethod = z.infer<typeof CertificateMethodSchema>;

export const DnsProviderSchema = z.enum(['cloudflare', 'aliyun', 'dnspod', 'manual']);
export type DnsProvider = z.infer<typeof DnsProviderSchema>;

export const CertificateStatusSchema = z.enum(['pending', 'valid', 'expired', 'error']);
export type CertificateStatus = z.infer<typeof CertificateStatusSchema>;

export const DNS_PROVIDER_LABELS: Record<DnsProvider, string> = {
  cloudflare: 'Cloudflare',
  aliyun: '阿里云 DNS',
  dnspod: '腾讯云 DNSPod',
  manual: '手动解析',
};

export const CertificateSchema = z.object({
  id: z.string(),
  name: z.string(),
  domains: z.array(z.string()),
  method: CertificateMethodSchema,
  dnsProvider: DnsProviderSchema.nullable(),
  status: CertificateStatusSchema,
  nodeId: z.string().nullable(),
  autoRenew: z.boolean(),
  issuedAt: TimestampSchema.nullable(),
  expiresAt: TimestampSchema.nullable(),
  lastError: z.string(),
  createdAt: TimestampSchema,
  updatedAt: TimestampSchema,
});
export type Certificate = z.infer<typeof CertificateSchema>;

export const CertificateChallengeSchema = z.object({
  domain: z.string(),
  fqdn: z.string(),
  value: z.string(),
});
export type CertificateChallenge = z.infer<typeof CertificateChallengeSchema>;

export const CertificateDeploymentSchema = z.object({
  nodeId: z.string(),
  fingerprint: z.string(),
  deployedAt: TimestampSchema,
});
export type CertificateDeployment = z.infer<typeof CertificateDeploymentSchema>;

export const CertificateDetailSchema = CertificateSchema.extend({
  certPem: z.string(),
  challenges: z.array(CertificateChallengeSchema),
  deployments: z.array(CertificateDeploymentSchema),
});
export type CertificateDetail = z.infer<typeof CertificateDetailSchema>;

export const CreateCertificateRequestSchema = z
  .object({
    name: z.string().trim().min(1).max(80),
    domains: z.array(SiteDomainSchema).min(1).max(50),
    method: CertificateMethodSchema.exclude(['upload']),
    dnsProvider: DnsProviderSchema.optional(),
    nodeId: z.string().trim().min(1).max(100).optional(),
    credentials: z.record(z.string(), z.string().max(512)).optional(),
    autoRenew: z.boolean().optional().default(true),
  })
  .superRefine((value, ctx) => {
    if (value.method === 'http-01') {
      if (!value.nodeId) ctx.addIssue({ code: 'custom', path: ['nodeId'], message: 'HTTP-01 验证需要选择节点' });
      if (value.domains.some((domain) => domain.startsWith('*.'))) {
        ctx.addIssue({ code: 'custom', path: ['domains'], message: 'HTTP-01 不支持泛域名' });
      }
    }
    if (value.method === 'dns-01' && !value.dnsProvider) {
      ctx.addIssue({ code: 'custom', path: ['dnsProvider'], message: '请选择 DNS 服务商' });
    }
  });
export type CreateCertificateRequest = z.infer<typeof CreateCertificateRequestSchema>;

export const UploadCertificateRequestSchema = z.object({
  name: z.string().trim().min(1).max(80),
  certPem: z.string().trim().min(64).max(256 * 1024),
  keyPem: z.string().trim().min(64).max(128 * 1024),
});
export type UploadCertificateRequest = z.infer<typeof UploadCertificateRequestSchema>;

export const DeployCertificateRequestSchema = z.object({
  nodeId: z.string().trim().min(1).max(100),
});
export type DeployCertificateRequest = z.infer<typeof DeployCertificateRequestSchema>;
