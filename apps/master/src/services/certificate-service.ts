import { createHash, createPublicKey, createPrivateKey, X509Certificate } from 'node:crypto';
import { resolveTxt } from 'node:dns/promises';
import * as acme from 'acme-client';
import type { FastifyBaseLogger } from 'fastify';
import {
  SiteActionResultSchema,
  type Certificate,
  type CertificateChallenge,
  type CertificateDeployment,
  type CertificateDetail,
  type CertificateMethod,
  type CertificateStatus,
  type CreateCertificateRequest,
  type DnsProvider,
  type UploadCertificateRequest,
} from '@xekipanel/protocol';
import type { MasterConfig } from '../config/index.js';
import type { CertificateDeploymentRow, CertificateRepository, CertificateRow } from '../db/repositories/certificates.js';
import type { SettingsRepository } from '../db/repositories/settings.js';
import type { SiteRepository } from '../db/repositories/sites.js';
import { AppError, isAppError } from '../errors.js';
import type { AgentGateway } from '../realtime/agent-gateway.js';
import { DNS_PROVIDERS, validateDnsCredentials, type DnsCredentials, type DnsFetch } from './dns-providers.js';
import type { NodeService } from './node-service.js';

const ACCOUNT_KEY_SETTING = 'acme.accountKey';
const RENEW_CHECK_BATCH = 5;

interface PendingChallenge {
  authzUrl: string;
  challengeUrl: string;
  token: string;
  domain: string;
  fqdn: string;
  value: string;
}

interface PendingOrder {
  order: acme.Order;
  csrPem: string;
  keyPem: string;
  challenges: PendingChallenge[];
}

interface IssuedCertificate {
  certPem: string;
  keyPem: string;
}

export interface ParsedCertificate {
  domains: string[];
  fingerprint: string;
  issuedAt: number;
  expiresAt: number;
}

function certificateBlock(certPem: string): string {
  const match = certPem.match(/-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/);
  if (!match) throw new AppError(400, 'invalid_certificate', '证书 PEM 格式无效');
  return match[0].trim() + '\n';
}

export function parseCertificatePem(certPem: string, keyPem?: string): ParsedCertificate {
  const block = certificateBlock(certPem);
  let cert: X509Certificate;
  try {
    cert = new X509Certificate(block);
  } catch {
    throw new AppError(400, 'invalid_certificate', '证书 PEM 格式无效');
  }
  if (keyPem !== undefined) {
    try {
      const key = createPrivateKey(keyPem);
      const derived = createPublicKey(key).export({ type: 'spki', format: 'der' });
      const embedded = cert.publicKey.export({ type: 'spki', format: 'der' });
      if (!Buffer.from(derived).equals(Buffer.from(embedded))) {
        throw new AppError(400, 'invalid_certificate', '证书与私钥不匹配');
      }
    } catch (error) {
      if (isAppError(error)) throw error;
      throw new AppError(400, 'invalid_certificate', '私钥 PEM 格式无效');
    }
  }
  const san = cert.subjectAltName ?? '';
  const domains = san
    .split(',')
    .map((part) => part.trim())
    .filter((part) => part.startsWith('DNS:'))
    .map((part) => part.slice(4).toLowerCase());
  if (domains.length === 0) {
    throw new AppError(400, 'invalid_certificate', '证书缺少 SAN 域名');
  }
  const expiresAt = new Date(cert.validTo).getTime();
  const issuedAt = new Date(cert.validFrom).getTime();
  if (!Number.isFinite(expiresAt) || !Number.isFinite(issuedAt)) {
    throw new AppError(400, 'invalid_certificate', '证书有效期无法解析');
  }
  return {
    domains: [...new Set(domains)],
    fingerprint: createHash('sha256').update(cert.raw).digest('hex'),
    issuedAt,
    expiresAt,
  };
}

export function certificateCoversDomain(certDomain: string, domain: string): boolean {
  const pattern = certDomain.toLowerCase();
  const target = domain.toLowerCase();
  if (pattern === target) return true;
  if (!pattern.startsWith('*.')) return false;
  if (target.startsWith('*.')) return false;
  const suffix = pattern.slice(1);
  if (!target.endsWith(suffix)) return false;
  const label = target.slice(0, target.length - suffix.length);
  return label.length > 0 && !label.includes('.');
}

export function certificateCoversDomains(certDomains: string[], domains: string[]): boolean {
  return domains.every((domain) => certDomains.some((certDomain) => certificateCoversDomain(certDomain, domain)));
}

export function certificateRowToView(row: CertificateRow): Certificate {
  let status: CertificateStatus = row.status;
  if (row.status === 'valid' && row.expires_at !== null && row.expires_at < Date.now()) status = 'expired';
  return {
    id: row.id,
    name: row.name,
    domains: safeJsonArray(row.domains_json),
    method: row.method,
    dnsProvider: row.dns_provider,
    status,
    nodeId: row.node_id,
    autoRenew: row.auto_renew === 1,
    issuedAt: row.issued_at,
    expiresAt: row.expires_at,
    lastError: row.last_error,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function safeJsonArray(raw: string): string[] {
  try {
    const value = JSON.parse(raw) as unknown;
    return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];
  } catch {
    return [];
  }
}

function safeCredentials(raw: string): DnsCredentials {
  try {
    const value = JSON.parse(raw) as unknown;
    if (!value || typeof value !== 'object') return {};
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>).filter((entry): entry is [string, string] => typeof entry[1] === 'string'),
    );
  } catch {
    return {};
  }
}

function errorMessage(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error);
  return text.replace(/\s+/g, ' ').trim().slice(0, 500) || '未知错误';
}

function deploymentView(row: CertificateDeploymentRow): CertificateDeployment {
  return { nodeId: row.node_id, fingerprint: row.fingerprint, deployedAt: row.deployed_at };
}

function pendingChallenges(raw: string): CertificateChallenge[] {
  if (!raw) return [];
  try {
    const pending = JSON.parse(raw) as PendingOrder;
    return (pending.challenges ?? []).map((item) => ({ domain: item.domain, fqdn: item.fqdn, value: item.value }));
  } catch {
    return [];
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export class CertificateService {
  private timer?: NodeJS.Timeout;
  private renewing = false;

  constructor(
    private readonly deps: {
      certificates: CertificateRepository;
      sites: SiteRepository;
      settings: SettingsRepository;
      nodes: NodeService;
      agents: AgentGateway;
      config: MasterConfig['certificates'];
      fetchImpl?: DnsFetch;
      logger: FastifyBaseLogger;
    },
  ) {}

  private get fetchImpl(): DnsFetch {
    return this.deps.fetchImpl ?? fetch;
  }

  listCertificates(): Certificate[] {
    return this.deps.certificates.list().map(certificateRowToView);
  }

  getCertificateRow(id: string): CertificateRow {
    const row = this.deps.certificates.findById(id);
    if (!row) throw new AppError(404, 'not_found', '证书不存在');
    return row;
  }

  getCertificateDetail(id: string): CertificateDetail {
    const row = this.getCertificateRow(id);
    const view = certificateRowToView(row);
    return {
      ...view,
      certPem: row.cert_pem,
      challenges: row.status === 'pending' ? pendingChallenges(row.pending_json) : [],
      deployments: this.deps.certificates.listDeployments(row.id).map(deploymentView),
    };
  }

  private async acmeClient(): Promise<acme.Client> {
    let key = this.deps.settings.get(ACCOUNT_KEY_SETTING);
    if (!key) {
      const generated = await acme.crypto.createPrivateKey();
      key = generated.toString();
      this.deps.settings.set(ACCOUNT_KEY_SETTING, key);
    }
    const client = new acme.Client({
      directoryUrl: this.deps.config.directory_url,
      accountKey: key,
      backoffAttempts: 6,
      backoffMin: 2000,
      backoffMax: 8000,
    });
    const contact = this.deps.config.email ? [`mailto:${this.deps.config.email}`] : undefined;
    await client.createAccount({ termsOfServiceAgreed: true, ...(contact ? { contact } : {}) });
    return client;
  }

  private async newOrder(domains: string[]): Promise<{ client: acme.Client; order: acme.Order; csrPem: string; keyPem: string; authzs: Awaited<ReturnType<acme.Client['getAuthorizations']>> }> {
    const client = await this.acmeClient();
    const [key, csr] = await acme.crypto.createCsr({ altNames: domains });
    const order = await client.createOrder({ identifiers: domains.map((domain) => ({ type: 'dns', value: domain })) });
    const authzs = await client.getAuthorizations(order);
    return { client, order, csrPem: csr.toString(), keyPem: key.toString(), authzs };
  }

  private async finalize(client: acme.Client, order: acme.Order, csrPem: string, keyPem: string): Promise<IssuedCertificate> {
    await client.finalizeOrder(order, csrPem);
    const certPem = await client.getCertificate(order);
    return { certPem, keyPem };
  }

  private async completeChallenges(
    client: acme.Client,
    items: Array<{ challenge: acme.Authorization['challenges'][number] }>,
  ): Promise<void> {
    for (const item of items) {
      await client.completeChallenge(item.challenge);
      await client.waitForValidStatus(item.challenge);
    }
  }

  private async waitForTxt(fqdn: string, value: string): Promise<void> {
    const deadline = Date.now() + this.deps.config.propagation_timeout_seconds * 1000;
    while (Date.now() < deadline) {
      try {
        const records = await resolveTxt(fqdn);
        if (records.some((parts) => parts.join('') === value)) return;
      } catch {
        // NXDOMAIN / SERVFAIL while the record propagates.
      }
      await sleep(this.deps.config.propagation_poll_seconds * 1000);
    }
    throw new Error(`DNS TXT 记录尚未生效: ${fqdn}`);
  }

  private async issueHttp01(row: CertificateRow, domains: string[]): Promise<IssuedCertificate> {
    const nodeId = row.node_id;
    if (!nodeId) throw new AppError(400, 'invalid_params', 'HTTP-01 验证需要选择节点');
    this.deps.nodes.getNode(nodeId);
    const { client, order, csrPem, keyPem, authzs } = await this.newOrder(domains);
    const written: string[] = [];
    try {
      const prepared: Array<{ challenge: acme.Authorization['challenges'][number] }> = [];
      for (const authz of authzs) {
        if (authz.wildcard) throw new Error('HTTP-01 不支持泛域名');
        const challenge = authz.challenges.find((item) => item.type === 'http-01');
        if (!challenge) throw new Error('CA 未提供 HTTP-01 验证方式');
        const keyAuthorization = await client.getChallengeKeyAuthorization(challenge);
        await this.deps.agents.call(nodeId, 'sites.acme.write', { token: challenge.token, keyAuthorization }, 20_000);
        written.push(challenge.token);
        prepared.push({ challenge });
      }
      await this.completeChallenges(client, prepared);
      return await this.finalize(client, order, csrPem, keyPem);
    } finally {
      for (const token of written) {
        await this.deps.agents.call(nodeId, 'sites.acme.remove', { token }, 15_000).catch(() => undefined);
      }
    }
  }

  private async issueDnsAuto(row: CertificateRow, domains: string[], provider: Exclude<DnsProvider, 'manual'>, creds: DnsCredentials): Promise<IssuedCertificate> {
    const impl = DNS_PROVIDERS[provider];
    const { client, order, csrPem, keyPem, authzs } = await this.newOrder(domains);
    const records: Array<{ fqdn: string; value: string; handle: string }> = [];
    try {
      const prepared: Array<{ challenge: acme.Authorization['challenges'][number] }> = [];
      for (const authz of authzs) {
        const challenge = authz.challenges.find((item) => item.type === 'dns-01');
        if (!challenge) throw new Error('CA 未提供 DNS-01 验证方式');
        const value = await client.getChallengeKeyAuthorization(challenge);
        const fqdn = `_acme-challenge.${authz.identifier.value}`;
        const { handle } = await impl.addTxt(this.fetchImpl, creds, fqdn, value);
        records.push({ fqdn, value, handle });
        prepared.push({ challenge });
      }
      for (const record of records) {
        await this.waitForTxt(record.fqdn, record.value);
      }
      await this.completeChallenges(client, prepared);
      return await this.finalize(client, order, csrPem, keyPem);
    } finally {
      for (const record of records) {
        await impl.removeTxt(this.fetchImpl, creds, record.fqdn, record.value, record.handle).catch(() => undefined);
      }
    }
  }

  private async createManualOrder(_row: CertificateRow, domains: string[]): Promise<string> {
    const { client, order, csrPem, keyPem, authzs } = await this.newOrder(domains);
    const challenges: PendingChallenge[] = [];
    for (const authz of authzs) {
      const challenge = authz.challenges.find((item) => item.type === 'dns-01');
      if (!challenge) throw new Error('CA 未提供 DNS-01 验证方式');
      const value = await client.getChallengeKeyAuthorization(challenge);
      challenges.push({
        authzUrl: authz.url,
        challengeUrl: challenge.url,
        token: challenge.token,
        domain: authz.identifier.value,
        fqdn: `_acme-challenge.${authz.identifier.value}`,
        value,
      });
    }
    const pending: PendingOrder = { order, csrPem, keyPem, challenges };
    return JSON.stringify(pending);
  }

  private async completeManualOrder(pending: PendingOrder): Promise<IssuedCertificate> {
    const client = await this.acmeClient();
    for (const item of pending.challenges) {
      const challenge = { url: item.challengeUrl } as acme.Authorization['challenges'][number];
      await client.completeChallenge(challenge);
      await client.waitForValidStatus(challenge);
    }
    return this.finalize(client, pending.order, pending.csrPem, pending.keyPem);
  }

  private async saveIssued(row: CertificateRow, issued: IssuedCertificate): Promise<void> {
    let parsed: ParsedCertificate;
    try {
      parsed = parseCertificatePem(issued.certPem, issued.keyPem);
    } catch (error) {
      throw new AppError(502, 'invalid_certificate', `CA 返回的证书无法解析: ${errorMessage(error)}`);
    }
    row.cert_pem = issued.certPem.trim() + '\n';
    row.key_pem = issued.keyPem.trim() + '\n';
    row.issued_at = parsed.issuedAt;
    row.expires_at = parsed.expiresAt;
    row.status = 'valid';
    row.pending_json = '';
    row.last_error = '';
    row.updated_at = Date.now();
    this.deps.certificates.update(row);
  }

  private async markFailure(row: CertificateRow, error: unknown, keepValid = true): Promise<void> {
    row.last_error = errorMessage(error);
    const stillValid = keepValid && row.status === 'valid' && row.cert_pem.length > 0 && (row.expires_at ?? 0) > Date.now();
    if (!stillValid) row.status = 'error';
    row.updated_at = Date.now();
    this.deps.certificates.update(row);
  }

  async requestCertificate(input: CreateCertificateRequest): Promise<CertificateDetail> {
    const domains = [...new Set(input.domains.map((domain) => domain.toLowerCase()))];
    const now = Date.now();
    const method = input.method;
    const dnsProvider = method === 'dns-01' ? (input.dnsProvider ?? 'manual') : null;
    let credentials: DnsCredentials = {};
    if (method === 'dns-01' && dnsProvider) credentials = validateDnsCredentials(dnsProvider, input.credentials);
    if (method === 'http-01') this.deps.nodes.getNode(input.nodeId!);
    const row: CertificateRow = {
      id: crypto.randomUUID(),
      name: input.name,
      domains_json: JSON.stringify(domains),
      method,
      dns_provider: dnsProvider,
      credentials_json: JSON.stringify(credentials),
      node_id: input.nodeId ?? null,
      status: 'pending',
      cert_pem: '',
      key_pem: '',
      pending_json: '',
      auto_renew: (input.autoRenew ?? true) && !(method === 'dns-01' && dnsProvider === 'manual') ? 1 : 0,
      issued_at: null,
      expires_at: null,
      last_error: '',
      created_at: now,
      updated_at: now,
    };
    this.deps.certificates.insert(row);
    await this.runIssuance(row, domains, credentials);
    return this.getCertificateDetail(row.id);
  }

  private async runIssuance(row: CertificateRow, domains: string[], credentials: DnsCredentials): Promise<void> {
    try {
      let issued: IssuedCertificate;
      if (row.method === 'http-01') {
        issued = await this.issueHttp01(row, domains);
      } else if (row.method === 'dns-01' && row.dns_provider === 'manual') {
        row.pending_json = await this.createManualOrder(row, domains);
        row.status = 'pending';
        row.last_error = '';
        row.updated_at = Date.now();
        this.deps.certificates.update(row);
        return;
      } else if (row.method === 'dns-01' && row.dns_provider) {
        issued = await this.issueDnsAuto(row, domains, row.dns_provider as Exclude<DnsProvider, 'manual'>, credentials);
      } else {
        throw new Error('不支持的签发方式');
      }
      await this.saveIssued(row, issued);
      await this.redeployToNodes(row);
    } catch (error) {
      await this.markFailure(row, error);
      throw new AppError(422, 'certificate_failed', `证书签发失败: ${errorMessage(error)}`);
    }
  }

  private async redeployToNodes(row: CertificateRow): Promise<void> {
    if (!row.cert_pem) return;
    const deployments = this.deps.certificates.listDeployments(row.id);
    for (const deployment of deployments) {
      if (!this.deps.agents.isOnline(deployment.node_id)) continue;
      try {
        await this.deployToNode(row, deployment.node_id);
      } catch (error) {
        this.deps.logger.warn({ err: error, nodeId: deployment.node_id, certificateId: row.id }, 'certificate redeploy failed');
      }
    }
  }

  async uploadCertificate(input: UploadCertificateRequest): Promise<CertificateDetail> {
    const parsed = parseCertificatePem(input.certPem, input.keyPem);
    if (parsed.expiresAt <= Date.now()) throw new AppError(400, 'invalid_certificate', '证书已过期');
    const now = Date.now();
    const row: CertificateRow = {
      id: crypto.randomUUID(),
      name: input.name,
      domains_json: JSON.stringify(parsed.domains),
      method: 'upload',
      dns_provider: null,
      credentials_json: '{}',
      node_id: null,
      status: 'valid',
      cert_pem: input.certPem.trim() + '\n',
      key_pem: input.keyPem.trim() + '\n',
      pending_json: '',
      auto_renew: 0,
      issued_at: parsed.issuedAt,
      expires_at: parsed.expiresAt,
      last_error: '',
      created_at: now,
      updated_at: now,
    };
    this.deps.certificates.insert(row);
    return this.getCertificateDetail(row.id);
  }

  async verifyPendingCertificate(id: string): Promise<CertificateDetail> {
    const row = this.getCertificateRow(id);
    if (row.method !== 'dns-01' || row.dns_provider !== 'manual') {
      throw new AppError(400, 'invalid_state', '该证书不需要手动 DNS 验证');
    }
    if (!row.pending_json) throw new AppError(400, 'invalid_state', '没有待验证的签发请求');
    let pending: PendingOrder;
    try {
      pending = JSON.parse(row.pending_json) as PendingOrder;
    } catch {
      throw new AppError(400, 'invalid_state', '待验证数据已损坏，请重新申请');
    }
    try {
      const issued = await this.completeManualOrder(pending);
      await this.saveIssued(row, issued);
      await this.redeployToNodes(row);
      return this.getCertificateDetail(row.id);
    } catch (error) {
      row.last_error = errorMessage(error);
      row.updated_at = Date.now();
      this.deps.certificates.update(row);
      throw new AppError(422, 'certificate_failed', `证书签发失败: ${errorMessage(error)}`);
    }
  }

  async renewCertificate(id: string): Promise<CertificateDetail> {
    const row = this.getCertificateRow(id);
    if (row.method === 'upload') throw new AppError(400, 'invalid_action', '上传的证书不支持自动续期，请上传新证书');
    const domains = safeJsonArray(row.domains_json);
    if (row.status === 'pending' && row.method === 'dns-01' && row.dns_provider === 'manual' && row.pending_json) {
      return this.getCertificateDetail(id);
    }
    row.last_error = '';
    if (row.method === 'dns-01' && row.dns_provider === 'manual') {
      try {
        row.pending_json = await this.createManualOrder(row, domains);
        row.status = 'pending';
        row.updated_at = Date.now();
        this.deps.certificates.update(row);
      } catch (error) {
        await this.markFailure(row, error, true);
        throw new AppError(422, 'certificate_failed', `证书续期失败: ${errorMessage(error)}`);
      }
      return this.getCertificateDetail(id);
    }
    const credentials = safeCredentials(row.credentials_json);
    row.status = 'pending';
    row.updated_at = Date.now();
    this.deps.certificates.update(row);
    try {
      let issued: IssuedCertificate;
      if (row.method === 'http-01') issued = await this.issueHttp01(row, domains);
      else issued = await this.issueDnsAuto(row, domains, row.dns_provider as Exclude<DnsProvider, 'manual'>, credentials);
      await this.saveIssued(row, issued);
      await this.redeployToNodes(row);
    } catch (error) {
      // Keep a still-valid certificate usable while recording the renewal failure.
      const stillValid = row.expires_at !== null && row.expires_at > Date.now() && row.cert_pem.length > 0;
      row.status = stillValid ? 'valid' : 'error';
      row.last_error = errorMessage(error);
      row.updated_at = Date.now();
      this.deps.certificates.update(row);
      throw new AppError(422, 'certificate_failed', `证书续期失败: ${errorMessage(error)}`);
    }
    return this.getCertificateDetail(id);
  }

  async deployCertificate(id: string, nodeId: string): Promise<CertificateDeployment> {
    const row = this.getCertificateRow(id);
    if (!row.cert_pem || !row.key_pem) throw new AppError(400, 'invalid_state', '证书尚未签发');
    if (row.status === 'pending') throw new AppError(400, 'invalid_state', '证书仍在等待验证');
    this.deps.nodes.getNode(nodeId);
    return this.deployToNode(row, nodeId);
  }

  private async deployToNode(row: CertificateRow, nodeId: string): Promise<CertificateDeployment> {
    const raw = await this.deps.agents.call(
      nodeId,
      'sites.certificates.deploy',
      { id: row.id, certPem: row.cert_pem, keyPem: row.key_pem },
      60_000,
    );
    const parsed = SiteActionResultSchema.safeParse(raw);
    if (!parsed.success) throw new AppError(502, 'invalid_agent_response', '节点返回了无效的证书部署结果');
    const fingerprint = createHash('sha256').update(row.cert_pem).digest('hex');
    const now = Date.now();
    this.deps.certificates.upsertDeployment(row.id, nodeId, fingerprint, now);
    return { nodeId, fingerprint, deployedAt: now };
  }

  deleteCertificate(id: string): void {
    this.getCertificateRow(id);
    const sites = this.deps.sites.listByCertificate(id);
    if (sites.length > 0) {
      const names = sites.map((site) => site.name).join(', ');
      throw new AppError(409, 'certificate_in_use', `证书正在被站点使用: ${names}`);
    }
    this.deps.certificates.delete(id);
  }

  startRenewalScheduler(logger: FastifyBaseLogger): void {
    const intervalMs = this.deps.config.check_interval_hours * 3600 * 1000;
    this.timer = setInterval(() => {
      void this.checkRenewals(logger);
    }, intervalMs);
    this.timer.unref?.();
  }

  stopRenewalScheduler(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
  }

  async checkRenewals(logger: FastifyBaseLogger): Promise<void> {
    if (this.renewing) return;
    this.renewing = true;
    try {
      const now = Date.now();
      const threshold = now + this.deps.config.renew_before_days * 86400 * 1000;
      const due = this.deps.certificates.list().filter((row) => {
        if (row.auto_renew !== 1 || row.status !== 'valid' || !row.cert_pem) return false;
        if (row.method === 'upload') return false;
        if (row.method === 'dns-01' && row.dns_provider === 'manual') return false;
        return row.expires_at !== null && row.expires_at <= threshold;
      });
      for (let index = 0; index < due.length; index += RENEW_CHECK_BATCH) {
        const batch = due.slice(index, index + RENEW_CHECK_BATCH);
        await Promise.all(
          batch.map(async (row) => {
            try {
              await this.renewCertificate(row.id);
            } catch (error) {
              logger.error({ err: error, certificateId: row.id }, 'automatic certificate renewal failed');
            }
          }),
        );
      }
    } finally {
      this.renewing = false;
    }
  }
}
