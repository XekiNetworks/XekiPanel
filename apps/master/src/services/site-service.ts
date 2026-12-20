import { randomUUID } from 'node:crypto';
import {
  SiteActionResultSchema,
  SiteRuntimeSchema,
  type CreateSiteRequest,
  type Site,
  type SiteActionResult,
  type SiteRuntime,
} from '@xekipanel/protocol';
import type { CertificateRepository } from '../db/repositories/certificates.js';
import type { SiteRepository, SiteRow } from '../db/repositories/sites.js';
import { AppError, isAppError } from '../errors.js';
import type { AgentGateway } from '../realtime/agent-gateway.js';
import { certificateCoversDomains, certificateRowToView } from './certificate-service.js';
import type { NodeService } from './node-service.js';

function parseDomains(raw: string): string[] {
  try {
    const value = JSON.parse(raw) as unknown;
    return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];
  } catch {
    return [];
  }
}

function rowToSite(row: SiteRow): Site {
  return {
    id: row.id,
    nodeId: row.node_id,
    name: row.name,
    domains: parseDomains(row.domains_json),
    type: row.site_type,
    root: row.root,
    upstream: row.upstream,
    ssl: row.ssl === 1,
    certificateId: row.certificate_id,
    enabled: row.enabled === 1,
    status: row.status,
    lastError: row.last_error,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : '站点配置应用失败';
}

interface ValidatedSpec {
  name: string;
  domains: string[];
  type: 'static' | 'proxy';
  root: string;
  upstream: string;
  ssl: boolean;
  certificateId: string | null;
}

export class SiteService {
  constructor(
    private readonly deps: {
      sites: SiteRepository;
      certificates: CertificateRepository;
      nodes: NodeService;
      agents: AgentGateway;
    },
  ) {}

  listSites(nodeId: string): Site[] {
    this.deps.nodes.getNode(nodeId);
    return this.deps.sites.listByNode(nodeId).map(rowToSite);
  }

  private getRow(id: string): SiteRow {
    const row = this.deps.sites.findById(id);
    if (!row) throw new AppError(404, 'not_found', '站点不存在');
    return row;
  }

  private validateCert(ssl: boolean, certificateId: string | null, domains: string[]): void {
    if (!ssl) return;
    if (!certificateId) throw new AppError(400, 'invalid_params', '开启 HTTPS 需要选择证书');
    const cert = this.deps.certificates.findById(certificateId);
    if (!cert) throw new AppError(400, 'invalid_params', '所选证书不存在');
    const view = certificateRowToView(cert);
    if (view.status !== 'valid' || !cert.cert_pem || !cert.key_pem) {
      throw new AppError(400, 'invalid_certificate', '所选证书尚未签发或已过期');
    }
    if (!certificateCoversDomains(view.domains, domains)) {
      throw new AppError(400, 'invalid_certificate', '所选证书未覆盖站点的全部域名');
    }
  }

  private normalizeInput(input: CreateSiteRequest): ValidatedSpec {
    const domains = [...new Set(input.domains.map((domain) => domain.toLowerCase()))];
    const name = input.name.trim();
    const root = input.type === 'static' ? input.root.trim() || `/var/www/${name}` : '';
    const upstream = input.type === 'proxy' ? input.upstream.trim() : '';
    const ssl = input.ssl;
    const certificateId = ssl ? (input.certificateId ?? null) : null;
    return { name, domains, type: input.type, root, upstream, ssl, certificateId };
  }

  async createSite(nodeId: string, input: CreateSiteRequest): Promise<Site> {
    this.deps.nodes.getNode(nodeId);
    const spec = this.normalizeInput(input);
    const duplicate = this.deps.sites.findByNodeAndName(nodeId, spec.name);
    if (duplicate) throw new AppError(409, 'site_name_exists', `该节点已存在同名站点: ${spec.name}`);
    this.validateCert(spec.ssl, spec.certificateId, spec.domains);
    const now = Date.now();
    const row: SiteRow = {
      id: randomUUID(),
      node_id: nodeId,
      name: spec.name,
      domains_json: JSON.stringify(spec.domains),
      site_type: spec.type,
      root: spec.root,
      upstream: spec.upstream,
      ssl: spec.ssl ? 1 : 0,
      certificate_id: spec.certificateId,
      enabled: 1,
      status: 'pending',
      last_error: '',
      created_at: now,
      updated_at: now,
    };
    this.deps.sites.insert(row);
    await this.applyRow(row);
    return rowToSite(row);
  }

  async updateSite(id: string, input: CreateSiteRequest): Promise<Site> {
    const row = this.getRow(id);
    const spec = this.normalizeInput(input);
    const duplicate = this.deps.sites.findByNodeAndName(row.node_id, spec.name);
    if (duplicate && duplicate.id !== id) throw new AppError(409, 'site_name_exists', `该节点已存在同名站点: ${spec.name}`);
    this.validateCert(spec.ssl, spec.certificateId, spec.domains);
    row.name = spec.name;
    row.domains_json = JSON.stringify(spec.domains);
    row.site_type = spec.type;
    row.root = spec.root;
    row.upstream = spec.upstream;
    row.ssl = spec.ssl ? 1 : 0;
    row.certificate_id = spec.certificateId;
    row.updated_at = Date.now();
    if (row.enabled === 1) {
      row.status = 'pending';
      this.deps.sites.update(row);
      await this.applyRow(row);
    } else {
      row.status = 'disabled';
      row.last_error = '';
      this.deps.sites.update(row);
    }
    return rowToSite(row);
  }

  private async applyRow(row: SiteRow): Promise<void> {
    const domains = parseDomains(row.domains_json);
    let certificate: { id: string; certPem: string; keyPem: string } | null = null;
    if (row.ssl === 1 && row.certificate_id) {
      const cert = this.deps.certificates.findById(row.certificate_id);
      if (!cert || !cert.cert_pem || !cert.key_pem) {
        row.status = 'error';
        row.last_error = '关联的证书不存在或尚未签发';
        row.updated_at = Date.now();
        this.deps.sites.update(row);
        throw new AppError(400, 'invalid_certificate', row.last_error);
      }
      certificate = { id: cert.id, certPem: cert.cert_pem, keyPem: cert.key_pem };
    }
    const payload = {
      site: {
        id: row.id,
        name: row.name,
        domains,
        type: row.site_type,
        root: row.root,
        upstream: row.upstream,
        ssl: row.ssl === 1,
      },
      certificate,
    };
    try {
      const raw = await this.deps.agents.call(row.node_id, 'sites.apply', payload, 45_000);
      const parsed = SiteActionResultSchema.safeParse(raw);
      if (!parsed.success) throw new AppError(502, 'invalid_agent_response', '节点返回了无效的站点配置结果');
      row.status = 'applied';
      row.last_error = '';
    } catch (error) {
      const message = errorMessage(error);
      row.status = 'error';
      row.last_error = message;
      row.updated_at = Date.now();
      this.deps.sites.update(row);
      throw new AppError(422, 'site_apply_failed', `站点配置应用失败: ${message}`);
    }
    row.updated_at = Date.now();
    this.deps.sites.update(row);
  }

  async applySite(id: string): Promise<Site> {
    const row = this.getRow(id);
    if (row.enabled !== 1) throw new AppError(400, 'invalid_state', '站点已停用，请先启用');
    row.status = 'pending';
    row.last_error = '';
    row.updated_at = Date.now();
    this.deps.sites.update(row);
    await this.applyRow(row);
    return rowToSite(row);
  }

  private async removeFromAgent(row: SiteRow): Promise<void> {
    try {
      const raw = await this.deps.agents.call(row.node_id, 'sites.remove', { id: row.id }, 30_000);
      const parsed = SiteActionResultSchema.safeParse(raw);
      if (!parsed.success) throw new AppError(502, 'invalid_agent_response', '节点返回了无效的站点移除结果');
    } catch (error) {
      if (isAppError(error) && (error.code === 'node_offline' || error.code === 'sites_unavailable')) return;
      throw error;
    }
  }

  async toggleSite(id: string, enabled: boolean): Promise<Site> {
    const row = this.getRow(id);
    if (enabled) {
      row.enabled = 1;
      row.status = 'pending';
      row.last_error = '';
      row.updated_at = Date.now();
      this.deps.sites.update(row);
      await this.applyRow(row);
      return rowToSite(row);
    }
    await this.removeFromAgent(row);
    row.enabled = 0;
    row.status = 'disabled';
    row.last_error = '';
    row.updated_at = Date.now();
    this.deps.sites.update(row);
    return rowToSite(row);
  }

  async deleteSite(id: string): Promise<void> {
    const row = this.getRow(id);
    if (row.enabled === 1) await this.removeFromAgent(row);
    this.deps.sites.delete(id);
  }

  private async callWithSchema<T>(
    nodeId: string,
    method: string,
    params: unknown,
    timeoutMs: number,
    parse: (raw: unknown) => T | null,
    message: string,
  ): Promise<T> {
    this.deps.nodes.getNode(nodeId);
    const raw = await this.deps.agents.call(nodeId, method, params, timeoutMs);
    const parsed = parse(raw);
    if (parsed === null) throw new AppError(502, 'invalid_agent_response', message);
    return parsed;
  }

  async getRuntime(nodeId: string): Promise<SiteRuntime> {
    return this.callWithSchema(
      nodeId,
      'sites.runtime.status',
      {},
      20_000,
      (raw) => {
        const parsed = SiteRuntimeSchema.safeParse(raw);
        return parsed.success ? parsed.data : null;
      },
      '节点返回了无效的运行时状态',
    );
  }

  async installRuntime(nodeId: string): Promise<SiteActionResult> {
    return this.callWithSchema(
      nodeId,
      'sites.runtime.install',
      {},
      15 * 60 * 1000,
      (raw) => {
        const parsed = SiteActionResultSchema.safeParse(raw);
        return parsed.success ? parsed.data : null;
      },
      '节点返回了无效的运行时部署结果',
    );
  }

  async reloadRuntime(nodeId: string): Promise<SiteActionResult> {
    return this.callWithSchema(
      nodeId,
      'sites.reload',
      {},
      40_000,
      (raw) => {
        const parsed = SiteActionResultSchema.safeParse(raw);
        return parsed.success ? parsed.data : null;
      },
      '节点返回了无效的重载结果',
    );
  }

  async removeRuntime(nodeId: string): Promise<SiteActionResult> {
    return this.callWithSchema(
      nodeId,
      'sites.runtime.remove',
      {},
      3 * 60 * 1000,
      (raw) => {
        const parsed = SiteActionResultSchema.safeParse(raw);
        return parsed.success ? parsed.data : null;
      },
      '节点返回了无效的运行时删除结果',
    );
  }
}
