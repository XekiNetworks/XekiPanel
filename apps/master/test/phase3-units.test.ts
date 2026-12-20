import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import type { AppCatalogItem } from '@xekipanel/protocol';
import {
  DNS_PROVIDERS,
  validateDnsCredentials,
  zoneCandidates,
  type DnsFetch,
} from '../src/services/dns-providers.js';
import {
  certificateCoversDomain,
  certificateCoversDomains,
  parseCertificatePem,
} from '../src/services/certificate-service.js';
import { renderComposeTemplate, validateAppParam } from '../src/services/app-catalog-service.js';
import { AppCatalogService } from '../src/services/app-catalog-service.js';
import { isAppError } from '../src/errors.js';

const CATALOG_PATH = fileURLToPath(new URL('../../../catalog/apps.json', import.meta.url));

const TEST_CERT = `-----BEGIN CERTIFICATE-----
MIIBhzCCAS2gAwIBAgIULYlFvEI3kDIKwEvcIfALR55NprEwCgYIKoZIzj0EAwIw
FjEUMBIGA1UEAwwLZXhhbXBsZS5jb20wHhcNMjYxMjE5MDMyNDQ4WhcNMzYxMjE2
MDMyNDQ4WjAWMRQwEgYDVQQDDAtleGFtcGxlLmNvbTBZMBMGByqGSM49AgEGCCqG
SM49AwEHA0IABCuBGO30u4RtGmYLqZHUJ9+XV8N1OYr53+f+O6nYMBp3g/AO7wNb
6qodFA2js9ddzOSDVsGErem2md16SdUB0UKjWTBXMB0GA1UdDgQWBBSNFY1r89lC
30jtBc2KDotSK+D03zAPBgNVHRMBAf8EBTADAQH/MCUGA1UdEQQeMByCC2V4YW1w
bGUuY29tgg0qLmV4YW1wbGUuY29tMAoGCCqGSM49BAMCA0gAMEUCIQDUmYpwA1h+
PaQhJYgVr2ccWwaCtubhSNU+ZtnLcmEnMgIgNxofpJAlLvluTmOfo3xVVPm/trJF
KFDEnz+41AqpeT8=
-----END CERTIFICATE-----`;

const TEST_KEY = `-----BEGIN PRIVATE KEY-----
MIGHAgEAMBMGByqGSM49AgEGCCqGSM49AwEHBG0wawIBAQQg617uJa/x9+jaf9Ew
VQBrTnlLaQ7ZTAzqFgj/mSdf2eWhRANCAAQrgRjt9LuEbRpmC6mR1Cffl1fDdTmK
+d/n/jup2DAad4PwDu8DW+qqHRQNo7PXXczkg1bBhK3ptpndeknVAdFC
-----END PRIVATE KEY-----`;

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

describe('DNS provider helpers', () => {
  it('builds zone candidates and validates credentials', () => {
    expect(zoneCandidates('_acme-challenge.a.example.com')).toEqual(['a.example.com', 'example.com']);
    expect(validateDnsCredentials('manual', undefined)).toEqual({});
    expect(() => validateDnsCredentials('cloudflare', {})).toThrowError('请填写完整的 DNS 服务商凭证');
    try {
      validateDnsCredentials('aliyun', { accessKeyId: 'id' });
      throw new Error('expected validation failure');
    } catch (error) {
      expect(isAppError(error) && error.code === 'invalid_credentials').toBe(true);
    }
  });

  it('adds and removes Cloudflare TXT records', async () => {
    const requests: Array<{ url: string; method: string; body?: unknown }> = [];
    const mockFetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      requests.push({ url, method: init?.method ?? 'GET', body: init?.body ? JSON.parse(String(init.body)) : undefined });
      if (url.includes('/zones?name=example.com')) return jsonResponse({ success: true, result: [{ id: 'zone-1', name: 'example.com' }] });
      if (init?.method === 'POST' && url.endsWith('/zones/zone-1/dns_records')) return jsonResponse({ success: true, result: { id: 'rec-1' } });
      if (init?.method === 'DELETE') return jsonResponse({ success: true, result: { id: 'rec-1' } });
      return jsonResponse({ success: false, errors: [{ message: 'unexpected' }] }, 500);
    }) as unknown as DnsFetch;

    const added = await DNS_PROVIDERS.cloudflare.addTxt(mockFetch, { apiToken: 'cf-token' }, '_acme-challenge.example.com', 'txt-value');
    expect(added.handle).toBe('rec-1');
    const create = requests.find((item) => item.method === 'POST');
    expect(create?.body).toMatchObject({ type: 'TXT', name: '_acme-challenge.example.com', content: 'txt-value' });
    await DNS_PROVIDERS.cloudflare.removeTxt(mockFetch, { apiToken: 'cf-token' }, '_acme-challenge.example.com', 'txt-value', 'rec-1');
    expect(requests.some((item) => item.method === 'DELETE' && item.url.endsWith('/zones/zone-1/dns_records/rec-1'))).toBe(true);
  });

  it('raises a credential error for rejected Cloudflare tokens', async () => {
    const mockFetch = vi.fn(async () => jsonResponse({ success: false, errors: [{ message: 'Invalid API Token' }] }, 401)) as unknown as DnsFetch;
    await expect(
      DNS_PROVIDERS.cloudflare.addTxt(mockFetch, { apiToken: 'bad-token' }, '_acme-challenge.example.com', 'value'),
    ).rejects.toMatchObject({ code: 'invalid_credentials' });
  });

  it('signs and sends Aliyun DNS requests', async () => {
    const urls: string[] = [];
    const mockFetch = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      urls.push(url);
      if (url.includes('Action=DescribeDomainRecords')) {
        if (url.includes('DomainName=sub.example.com')) {
          return jsonResponse({ Code: 'InvalidDomainName.NoExist', Message: 'domain not found' }, 400);
        }
        return jsonResponse({ TotalCount: 0 });
      }
      if (url.includes('Action=AddDomainRecord')) return jsonResponse({ RecordId: 'ali-123' });
      if (url.includes('Action=DeleteDomainRecord')) return jsonResponse({ RecordId: 'ali-123' });
      return jsonResponse({ Code: 'Unexpected', Message: 'unexpected' });
    }) as unknown as DnsFetch;
    const creds = { accessKeyId: 'ak-id', accessKeySecret: 'ak-secret' };
    const added = await DNS_PROVIDERS.aliyun.addTxt(mockFetch, creds, '_acme-challenge.sub.example.com', 'ali-value');
    expect(added.handle).toBe('ali-123');
    const addUrl = urls.find((url) => url.includes('Action=AddDomainRecord'));
    expect(addUrl).toContain('DomainName=example.com');
    expect(addUrl).toContain('RR=_acme-challenge.sub');
    expect(addUrl).toContain('Type=TXT');
    expect(addUrl).toContain('Signature=');
    expect(addUrl).toContain('SignatureNonce=');
    await DNS_PROVIDERS.aliyun.removeTxt(mockFetch, creds, '_acme-challenge.sub.example.com', 'ali-value', 'ali-123');
    expect(urls.some((url) => url.includes('Action=DeleteDomainRecord') && url.includes('RecordId=ali-123'))).toBe(true);
  });

  it('uses TC3 signing for Tencent DNSPod', async () => {
    const calls: Array<{ action: string | null; auth: string | null; body: Record<string, unknown> }> = [];
    const mockFetch = vi.fn(async (_input: string | URL | Request, init?: RequestInit) => {
      const headers = (init?.headers ?? {}) as Record<string, string>;
      const action = headers['X-TC-Action'] ?? null;
      const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
      calls.push({ action, auth: headers.Authorization ?? null, body });
      if (action === 'DescribeDomainList') {
        return jsonResponse({ Response: { DomainList: [{ Name: 'example.com', ID: 1 }] } });
      }
      if (action === 'CreateRecord') return jsonResponse({ Response: { RecordId: 987 } });
      if (action === 'DeleteRecord') return jsonResponse({ Response: { RecordId: 987 } });
      return jsonResponse({ Response: { Error: { Code: 'Unexpected', Message: 'unexpected' } } });
    }) as unknown as DnsFetch;
    const creds = { secretId: 'sid', secretKey: 'skey' };
    const added = await DNS_PROVIDERS.dnspod.addTxt(mockFetch, creds, '_acme-challenge.example.com', 'dnspod-value');
    expect(added.handle).toBe('987');
    const create = calls.find((call) => call.action === 'CreateRecord');
    expect(create?.auth?.startsWith('TC3-HMAC-SHA256 Credential=sid/')).toBe(true);
    expect(create?.auth).toContain('SignedHeaders=content-type;host');
    expect(create?.body).toMatchObject({
      Domain: 'example.com',
      SubDomain: '_acme-challenge',
      RecordType: 'TXT',
      Value: 'dnspod-value',
    });
    await DNS_PROVIDERS.dnspod.removeTxt(mockFetch, creds, '_acme-challenge.example.com', 'dnspod-value', '987');
    expect(calls.some((call) => call.action === 'DeleteRecord' && call.body.RecordId === 987)).toBe(true);
  });
});

describe('Certificate helpers', () => {
  it('parses certificates and checks wildcard coverage', () => {
    const parsed = parseCertificatePem(TEST_CERT, TEST_KEY);
    expect(parsed.domains).toEqual(['example.com', '*.example.com']);
    expect(parsed.expiresAt).toBeGreaterThan(Date.now());
    expect(parsed.fingerprint).toMatch(/^[0-9a-f]{64}$/);
    expect(certificateCoversDomain('*.example.com', 'www.example.com')).toBe(true);
    expect(certificateCoversDomain('*.example.com', 'a.b.example.com')).toBe(false);
    expect(certificateCoversDomain('example.com', 'www.example.com')).toBe(false);
    expect(certificateCoversDomains(['example.com', '*.example.com'], ['example.com', 'www.example.com'])).toBe(true);
    expect(certificateCoversDomains(['example.com'], ['example.org'])).toBe(false);
    expect(() => parseCertificatePem(TEST_CERT, TEST_CERT)).toThrowError();
  });
});

describe('App catalog helpers', () => {
  const item: AppCatalogItem = {
    id: 'demo-app',
    name: 'Demo',
    category: '工具',
    version: '1',
    description: '',
    params: [
      { key: 'port', label: '端口', type: 'port', required: true, default: 8080 },
      { key: 'password', label: '密码', type: 'password', required: true },
      { key: 'data_dir', label: '目录', type: 'path', required: true, default: '/opt/xekipanel/demo' },
      { key: 'mode', label: '模式', type: 'select', required: true, default: 'fast', options: [{ label: '快速', value: 'fast' }, { label: '安全', value: 'safe' }] },
    ],
    compose: 'services:\n  demo:\n    image: demo:1\n    command: ["--pass", "{{password}}", "--dir", "{{data_dir}}", "--mode", "{{mode}}"]\n    ports:\n      - "{{port}}:80"\n',
  };

  it('validates parameter types and ranges', () => {
    expect(validateAppParam(item.params[0]!, undefined)).toBe(8080);
    expect(validateAppParam(item.params[0]!, '9000')).toBe(9000);
    expect(() => validateAppParam(item.params[0]!, 70000)).toThrowError('必须在 1-65535 之间');
    expect(() => validateAppParam(item.params[2]!, 'relative/path')).toThrowError();
    expect(() => validateAppParam(item.params[2]!, '/opt/../etc')).toThrowError();
    expect(() => validateAppParam(item.params[3]!, 'turbo')).toThrowError('不在可选范围内');
    expect(() => validateAppParam({ ...item.params[1]!, default: undefined }, undefined)).toThrowError('缺少参数');
  });

  it('renders compose templates with YAML-safe escaping', () => {
    const rendered = renderComposeTemplate(item, { password: 'pa"ss\\word', mode: 'safe' });
    expect(rendered.compose).toContain('"--pass", "pa\\"ss\\\\word"');
    expect(rendered.compose).toContain('"--dir", "/opt/xekipanel/demo"');
    expect(rendered.compose).toContain('- "8080:80"');
    expect(JSON.parse(rendered.params)).toMatchObject({ port: 8080, mode: 'safe', password: 'pa"ss\\word' });
    expect(() => renderComposeTemplate(item, { unknown: 'x', password: 'x' })).toThrowError('未知参数');
    expect(() =>
      renderComposeTemplate({ ...item, compose: 'services:\n  x:\n    image: "{{missing}}"\n' }, { password: 'x' }),
    ).toThrowError('未定义的参数');
    expect(() =>
      renderComposeTemplate({ ...item, compose: 'services:\n  x:\n    image: "{{port}}"\n  y:\n    extra: "{{leftover}}"\n' }, { password: 'x' }),
    ).toThrowError();
  });

  it('loads the local catalog file and caches remote catalogs', async () => {
    const local = new AppCatalogService({
      apps: {} as never,
      nodes: {} as never,
      agents: {} as never,
      config: { source: 'local', local_path: CATALOG_PATH, remote_url: 'https://example.test/apps.json', timeout_seconds: 5, cache_ttl_seconds: 60 },
    });
    const localCatalog = await local.getCatalog();
    expect(localCatalog.source).toBe('local');
    const ids = localCatalog.apps.map((app) => app.id);
    expect(ids).toContain('uptime-kuma');
    expect(ids).toContain('redis');
    expect(new Set(ids).size).toBe(ids.length);
    const raw = JSON.parse(readFileSync(CATALOG_PATH, 'utf8')) as { apps: Array<{ id: string; params?: Array<{ key: string }> }> };
    for (const app of raw.apps) {
      expect(app.params?.length ?? 0).toBeGreaterThan(0);
    }

    const catalogBody = JSON.stringify({ version: 1, apps: [item] });
    let fetchCount = 0;
    let fail = false;
    const mockFetch = vi.fn(async () => {
      fetchCount += 1;
      if (fail) throw new Error('network down');
      return jsonResponse({ version: 1, apps: [item] });
    }) as unknown as DnsFetch;
    expect(catalogBody.length).toBeGreaterThan(0);
    const remote = new AppCatalogService({
      apps: {} as never,
      nodes: {} as never,
      agents: {} as never,
      config: { source: 'remote', local_path: CATALOG_PATH, remote_url: 'https://example.test/apps.json', timeout_seconds: 5, cache_ttl_seconds: 60 },
      fetchImpl: mockFetch,
    });
    const first = await remote.getCatalog();
    expect(first.apps).toHaveLength(1);
    await remote.getCatalog();
    expect(fetchCount).toBe(1);
    await remote.getCatalog(true);
    expect(fetchCount).toBe(2);
    fail = true;
    const stale = await remote.getCatalog(true);
    expect(stale.apps).toHaveLength(1);
    const badRemote = new AppCatalogService({
      apps: {} as never,
      nodes: {} as never,
      agents: {} as never,
      config: { source: 'remote', local_path: CATALOG_PATH, remote_url: 'https://example.test/apps.json', timeout_seconds: 5, cache_ttl_seconds: 60 },
      fetchImpl: mockFetch,
    });
    await expect(badRemote.getCatalog()).rejects.toMatchObject({ code: 'catalog_unavailable' });
  });
});
