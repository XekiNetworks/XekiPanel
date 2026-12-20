import { createHash, createHmac, randomUUID } from 'node:crypto';
import type { DnsProvider } from '@xekipanel/protocol';
import { AppError } from '../errors.js';

export type DnsFetch = typeof fetch;
export type DnsCredentials = Record<string, string>;

export interface AutoDnsProviderId {
  id: Exclude<DnsProvider, 'manual'>;
  label: string;
  fields: Array<{ key: string; label: string; secret?: boolean }>;
  addTxt(fetchImpl: DnsFetch, creds: DnsCredentials, fqdn: string, value: string): Promise<{ handle: string }>;
  removeTxt(fetchImpl: DnsFetch, creds: DnsCredentials, fqdn: string, value: string, handle: string): Promise<void>;
}

function cleanFqdn(fqdn: string): string {
  return fqdn.replace(/\.$/, '').toLowerCase();
}

export function zoneCandidates(fqdn: string): string[] {
  const labels = cleanFqdn(fqdn).split('.');
  const candidates: string[] = [];
  for (let i = 1; i < labels.length - 1; i += 1) {
    candidates.push(labels.slice(i).join('.'));
  }
  return candidates;
}

function relativeName(fqdn: string, zone: string): string {
  const full = cleanFqdn(fqdn);
  const base = cleanFqdn(zone);
  if (full === base) return '@';
  return full.slice(0, -(base.length + 1));
}

function requireFields<T extends string>(creds: DnsCredentials, keys: readonly T[]): Record<T, string> {
  const result = {} as Record<T, string>;
  for (const key of keys) {
    const value = creds[key]?.trim();
    if (!value) throw new AppError(400, 'invalid_credentials', '请填写完整的 DNS 服务商凭证');
    result[key] = value;
  }
  return result;
}

// ---- Cloudflare ----

interface CloudflareEnvelope {
  success?: boolean;
  errors?: Array<{ code?: number; message?: string }>;
  result?: unknown;
}

async function cloudflareRequest(
  fetchImpl: DnsFetch,
  token: string,
  method: string,
  pathname: string,
  body?: unknown,
): Promise<unknown> {
  const response = await fetchImpl(`https://api.cloudflare.com/client/v4${pathname}`, {
    method,
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(15_000),
  });
  const text = await response.text();
  let envelope: CloudflareEnvelope = {};
  try {
    envelope = JSON.parse(text) as CloudflareEnvelope;
  } catch {
    // Keep the generic error below.
  }
  if (!response.ok || envelope.success === false) {
    const detail = (envelope.errors ?? [])
      .map((item) => item.message)
      .filter(Boolean)
      .join('; ');
    if (response.status === 401 || response.status === 403) {
      throw new AppError(400, 'invalid_credentials', 'Cloudflare 凭证无效或缺少 DNS 编辑权限');
    }
    throw new Error(`Cloudflare API 请求失败: ${detail || `HTTP ${response.status}`}`);
  }
  return envelope.result;
}

async function cloudflareFindZone(fetchImpl: DnsFetch, token: string, fqdn: string): Promise<{ id: string; name: string }> {
  for (const candidate of zoneCandidates(fqdn)) {
    const result = (await cloudflareRequest(
      fetchImpl,
      token,
      'GET',
      `/zones?name=${encodeURIComponent(candidate)}`,
    )) as Array<{ id?: string; name?: string }> | undefined;
    const match = Array.isArray(result) ? result.find((item) => item.name === candidate) : undefined;
    if (match?.id) return { id: match.id, name: match.name ?? candidate };
  }
  throw new Error('未在 Cloudflare 账户中找到匹配的域名区域');
}

const cloudflare: AutoDnsProviderId = {
  id: 'cloudflare',
  label: 'Cloudflare',
  fields: [{ key: 'apiToken', label: 'API Token', secret: true }],
  async addTxt(fetchImpl, rawCreds, fqdn, value) {
    const creds = requireFields(rawCreds, ['apiToken']);
    const zone = await cloudflareFindZone(fetchImpl, creds.apiToken, fqdn);
    const result = (await cloudflareRequest(fetchImpl, creds.apiToken, 'POST', `/zones/${zone.id}/dns_records`, {
      type: 'TXT',
      name: cleanFqdn(fqdn),
      content: value,
      ttl: 120,
    })) as { id?: string };
    if (!result?.id) throw new Error('Cloudflare 未返回记录 ID');
    return { handle: result.id };
  },
  async removeTxt(fetchImpl, rawCreds, fqdn, _value, handle) {
    const creds = requireFields(rawCreds, ['apiToken']);
    const zone = await cloudflareFindZone(fetchImpl, creds.apiToken, fqdn);
    await cloudflareRequest(fetchImpl, creds.apiToken, 'DELETE', `/zones/${zone.id}/dns_records/${encodeURIComponent(handle)}`);
  },
};

// ---- Aliyun DNS ----

function rfc3986(value: string): string {
  return encodeURIComponent(value).replace(/[!'()*]/g, (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`);
}

function aliyunSign(params: Record<string, string>, accessKeySecret: string): string {
  const canonical = Object.keys(params)
    .sort()
    .map((key) => `${rfc3986(key)}=${rfc3986(params[key] ?? '')}`)
    .join('&');
  const stringToSign = `GET&%2F&${rfc3986(canonical)}`;
  const digest = createHmac('sha1', `${accessKeySecret}&`).update(stringToSign).digest('base64');
  return canonical + '&Signature=' + rfc3986(digest);
}

interface AliyunEnvelope {
  Code?: string;
  Message?: string;
  RecordId?: string | number;
  DomainRecords?: { Record?: Array<{ RR?: string; Value?: string; Type?: string }> };
}

async function aliyunRequest(
  fetchImpl: DnsFetch,
  creds: { accessKeyId: string; accessKeySecret: string },
  action: string,
  extra: Record<string, string>,
): Promise<AliyunEnvelope> {
  const params: Record<string, string> = {
    Action: action,
    Format: 'JSON',
    Version: '2015-01-09',
    AccessKeyId: creds.accessKeyId,
    SignatureMethod: 'HMAC-SHA1',
    Timestamp: new Date().toISOString().replace(/\.\d{3}Z$/, 'Z'),
    SignatureVersion: '1.0',
    SignatureNonce: randomUUID(),
    ...extra,
  };
  const query = aliyunSign(params, creds.accessKeySecret);
  const response = await fetchImpl(`https://alidns.aliyuncs.com/?${query}`, { signal: AbortSignal.timeout(15_000) });
  const text = await response.text();
  let envelope: AliyunEnvelope = {};
  try {
    envelope = JSON.parse(text) as AliyunEnvelope;
  } catch {
    // Keep the generic error below.
  }
  if (envelope.Code) {
    if (envelope.Code === 'InvalidAccessKeyId.NotFound' || envelope.Code === 'SignatureDoesNotMatch' || envelope.Code === 'InvalidAccessKeyId') {
      throw new AppError(400, 'invalid_credentials', '阿里云 AccessKey 无效或签名校验失败');
    }
    throw new Error(`阿里云 DNS: ${envelope.Code} ${envelope.Message ?? ''}`.trim());
  }
  if (!response.ok) throw new Error(`阿里云 DNS 请求失败: HTTP ${response.status}`);
  return envelope;
}

function isAliyunMissingDomain(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /InvalidDomainName|DomainNotExist|DomainRecordNotBelong/i.test(message) && /NoExist|Unregistered|NotExist/i.test(message);
}

async function aliyunFindZone(fetchImpl: DnsFetch, creds: { accessKeyId: string; accessKeySecret: string }, fqdn: string): Promise<string> {
  for (const candidate of zoneCandidates(fqdn)) {
    try {
      await aliyunRequest(fetchImpl, creds, 'DescribeDomainRecords', { DomainName: candidate, PageSize: '1' });
      return candidate;
    } catch (error) {
      if (isAliyunMissingDomain(error)) continue;
      throw error;
    }
  }
  throw new Error('未在阿里云 DNS 账户中找到匹配的域名');
}

const aliyun: AutoDnsProviderId = {
  id: 'aliyun',
  label: '阿里云 DNS',
  fields: [
    { key: 'accessKeyId', label: 'AccessKey ID' },
    { key: 'accessKeySecret', label: 'AccessKey Secret', secret: true },
  ],
  async addTxt(fetchImpl, rawCreds, fqdn, value) {
    const creds = requireFields(rawCreds, ['accessKeyId', 'accessKeySecret']);
    const zone = await aliyunFindZone(fetchImpl, creds, fqdn);
    const envelope = await aliyunRequest(fetchImpl, creds, 'AddDomainRecord', {
      DomainName: zone,
      RR: relativeName(fqdn, zone),
      Type: 'TXT',
      Value: value,
      TTL: '120',
    });
    if (envelope.RecordId === undefined || envelope.RecordId === null) throw new Error('阿里云 DNS 未返回记录 ID');
    return { handle: String(envelope.RecordId) };
  },
  async removeTxt(fetchImpl, rawCreds, _fqdn, _value, handle) {
    const creds = requireFields(rawCreds, ['accessKeyId', 'accessKeySecret']);
    await aliyunRequest(fetchImpl, creds, 'DeleteDomainRecord', { RecordId: handle });
  },
};

// ---- Tencent Cloud DNSPod ----

function sha256Hex(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

function hmacSha256(key: string | Buffer, value: string): Buffer {
  return createHmac('sha256', key).update(value).digest();
}

interface DnspodEnvelope {
  Response?: {
    Error?: { Code?: string; Message?: string };
    DomainList?: Array<{ Name?: string; ID?: number }>;
    RecordId?: number;
  };
}

async function dnspodRequest(
  fetchImpl: DnsFetch,
  creds: { secretId: string; secretKey: string },
  action: string,
  payload: Record<string, unknown>,
): Promise<NonNullable<DnspodEnvelope['Response']>> {
  const host = 'dnspod.tencentcloudapi.com';
  const contentType = 'application/json; charset=utf-8';
  const timestamp = Math.floor(Date.now() / 1000);
  const date = new Date(timestamp * 1000).toISOString().slice(0, 10);
  const body = JSON.stringify(payload);
  const canonicalHeaders = `content-type:${contentType}\nhost:${host}\n`;
  const signedHeaders = 'content-type;host';
  const canonicalRequest = `POST\n/\n\n${canonicalHeaders}\n${signedHeaders}\n${sha256Hex(body)}`;
  const credentialScope = `${date}/dnspod/tc3_request`;
  const stringToSign = `TC3-HMAC-SHA256\n${timestamp}\n${credentialScope}\n${sha256Hex(canonicalRequest)}`;
  const secretDate = hmacSha256(`TC3${creds.secretKey}`, date);
  const secretService = hmacSha256(secretDate, 'dnspod');
  const secretSigning = hmacSha256(secretService, 'tc3_request');
  const signature = createHmac('sha256', secretSigning).update(stringToSign).digest('hex');
  const authorization = `TC3-HMAC-SHA256 Credential=${creds.secretId}/${credentialScope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;
  const response = await fetchImpl(`https://${host}`, {
    method: 'POST',
    headers: {
      Authorization: authorization,
      'Content-Type': contentType,
      Host: host,
      'X-TC-Action': action,
      'X-TC-Timestamp': String(timestamp),
      'X-TC-Version': '2021-03-23',
    },
    body,
    signal: AbortSignal.timeout(15_000),
  });
  const text = await response.text();
  let envelope: DnspodEnvelope = {};
  try {
    envelope = JSON.parse(text) as DnspodEnvelope;
  } catch {
    // Keep the generic error below.
  }
  const result = envelope.Response;
  if (!result) throw new Error(`腾讯云 DNSPod 请求失败: HTTP ${response.status}`);
  if (result.Error) {
    const code = result.Error.Code ?? 'Error';
    if (/AuthFailure|InvalidCredential|UnauthorizedOperation/.test(code)) {
      throw new AppError(400, 'invalid_credentials', '腾讯云 SecretId/SecretKey 无效或缺少 DNSPod 权限');
    }
    throw new Error(`腾讯云 DNSPod: ${code} ${result.Error.Message ?? ''}`.trim());
  }
  return result;
}

async function dnspodFindZone(fetchImpl: DnsFetch, creds: { secretId: string; secretKey: string }, fqdn: string): Promise<string> {
  const result = await dnspodRequest(fetchImpl, creds, 'DescribeDomainList', { Offset: 0, Limit: 3000 });
  const full = cleanFqdn(fqdn);
  const matches = (result.DomainList ?? [])
    .map((item) => item.Name?.toLowerCase() ?? '')
    .filter((name) => name.length > 0 && (full === name || full.endsWith(`.${name}`)))
    .sort((a, b) => b.length - a.length);
  const top = matches[0];
  if (!top) throw new Error('未在腾讯云 DNSPod 账户中找到匹配的域名');
  return top;
}

const dnspod: AutoDnsProviderId = {
  id: 'dnspod',
  label: '腾讯云 DNSPod',
  fields: [
    { key: 'secretId', label: 'SecretId' },
    { key: 'secretKey', label: 'SecretKey', secret: true },
  ],
  async addTxt(fetchImpl, rawCreds, fqdn, value) {
    const creds = requireFields(rawCreds, ['secretId', 'secretKey']);
    const zone = await dnspodFindZone(fetchImpl, creds, fqdn);
    const result = await dnspodRequest(fetchImpl, creds, 'CreateRecord', {
      Domain: zone,
      SubDomain: relativeName(fqdn, zone),
      RecordType: 'TXT',
      RecordLine: '默认',
      Value: value,
      TTL: 600,
    });
    if (result.RecordId === undefined || result.RecordId === null) throw new Error('腾讯云 DNSPod 未返回记录 ID');
    return { handle: String(result.RecordId) };
  },
  async removeTxt(fetchImpl, rawCreds, fqdn, _value, handle) {
    const creds = requireFields(rawCreds, ['secretId', 'secretKey']);
    const zone = await dnspodFindZone(fetchImpl, creds, fqdn);
    await dnspodRequest(fetchImpl, creds, 'DeleteRecord', { Domain: zone, RecordId: Number(handle) });
  },
};

export const DNS_PROVIDERS: Record<Exclude<DnsProvider, 'manual'>, AutoDnsProviderId> = {
  cloudflare,
  aliyun,
  dnspod,
};

export function validateDnsCredentials(provider: DnsProvider, raw: DnsCredentials | undefined): DnsCredentials {
  if (provider === 'manual') return {};
  const impl = DNS_PROVIDERS[provider];
  if (!impl) throw new AppError(400, 'invalid_params', '不支持的 DNS 服务商');
  const creds = raw ?? {};
  const normalized = requireFields(
    creds,
    impl.fields.map((field) => field.key),
  );
  for (const value of Object.values(normalized)) {
    if (value.length > 512 || /[\r\n]/.test(value)) {
      throw new AppError(400, 'invalid_credentials', 'DNS 服务商凭证格式无效');
    }
  }
  return normalized;
}
