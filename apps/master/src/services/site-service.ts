import { randomUUID } from 'node:crypto';
import {
  SiteActionResultSchema,
  SiteConfigPreviewSchema,
  SiteRuntimeSchema,
  type CreateSiteRequest,
  type ResetSiteConfigRequest,
  type SaveSiteConfigRequest,
  type Site,
  type SiteActionResult,
  type SiteApplySite,
  type SiteConfigPreview,
  type SiteConfigView,
  type SiteRuntime,
} from '@xekipanel/protocol';
import type { CertificateRepository } from '../db/repositories/certificates.js';
import type { SiteRepository, SiteRow } from '../db/repositories/sites.js';
import { AppError, isAppError } from '../errors.js';
import type { AgentGateway } from '../realtime/agent-gateway.js';
import { certificateCoversDomains, certificateRowToView } from './certificate-service.js';
import type { NodeService } from './node-service.js';
import { configHash, mergeSiteConfig, validateConfigContent } from './site-config-merge.js';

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
    hasCustomConfig: row.custom_config !== null,
    configConflict: row.config_conflict === 1,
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

interface CertificatePayload {
  id: string;
  certPem: string;
  keyPem: string;
}

const CONFLICT_MESSAGE = '自动生成配置与自定义修改存在冲突，请打开配置编辑器处理';

export class SiteService {
  private readonly siteLocks = new Map<string, Promise<unknown>>();

  constructor(
    private readonly deps: {
      sites: SiteRepository;
      certificates: CertificateRepository;
      nodes: NodeService;
      agents: AgentGateway;
    },
  ) {}

  private withSiteLock<T>(id: string, task: () => Promise<T>): Promise<T> {
    const previous = this.siteLocks.get(id) ?? Promise.resolve();
    const run = previous.catch(() => undefined).then(task);
    this.siteLocks.set(id, run);
    return run.finally(() => {
      if (this.siteLocks.get(id) === run) this.siteLocks.delete(id);
    });
  }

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

  private specFromRow(row: SiteRow): SiteApplySite {
    return {
      id: row.id,
      name: row.name,
      domains: parseDomains(row.domains_json),
      type: row.site_type,
      root: row.root,
      upstream: row.upstream,
      ssl: row.ssl === 1,
    };
  }

  private certificateForRow(row: SiteRow): CertificatePayload | null {
    if (row.ssl !== 1) return null;
    if (!row.certificate_id) throw new AppError(400, 'invalid_certificate', '关联的证书不存在或尚未签发');
    const cert = this.deps.certificates.findById(row.certificate_id);
    if (!cert || !cert.cert_pem || !cert.key_pem) {
      throw new AppError(400, 'invalid_certificate', '关联的证书不存在或尚未签发');
    }
    return { id: cert.id, certPem: cert.cert_pem, keyPem: cert.key_pem };
  }

  private async callAction(nodeId: string, method: string, params: unknown, timeoutMs: number): Promise<SiteActionResult> {
    const raw = await this.deps.agents.call(nodeId, method, params, timeoutMs);
    const parsed = SiteActionResultSchema.safeParse(raw);
    if (!parsed.success) throw new AppError(502, 'invalid_agent_response', '节点返回了无效的站点配置结果');
    return parsed.data;
  }

  private async callGenerated(row: SiteRow, certificate: CertificatePayload | null): Promise<void> {
    await this.callAction(
      row.node_id,
      'sites.apply',
      { site: this.specFromRow(row), certificate },
      45_000,
    );
  }

  private async callContent(
    row: SiteRow,
    content: string,
    certificate: CertificatePayload | null,
  ): Promise<void> {
    await this.callAction(
      row.node_id,
      'sites.config.apply',
      { id: row.id, content, certificate },
      45_000,
    );
  }

  private async previewSite(
    nodeId: string,
    site: SiteApplySite,
    certificateId: string | null,
  ): Promise<SiteConfigPreview> {
    const raw = await this.deps.agents.call(
      nodeId,
      'sites.config.preview',
      { site, certificateId: site.ssl ? certificateId : null },
      20_000,
    );
    const parsed = SiteConfigPreviewSchema.safeParse(raw);
    if (!parsed.success) throw new AppError(502, 'invalid_agent_response', '节点返回了无效的配置预览结果');
    return parsed.data;
  }

  private markApplyError(row: SiteRow, error: unknown, code: string, prefix: string): AppError {
    const message = errorMessage(error);
    row.status = 'error';
    row.last_error = message;
    row.updated_at = Date.now();
    this.deps.sites.update(row);
    return new AppError(422, code, `${prefix}: ${message}`);
  }

  private wrapApplyError(error: unknown, prefix: string): AppError {
    return new AppError(422, 'site_apply_failed', `${prefix}: ${errorMessage(error)}`);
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
      custom_config: null,
      custom_base_config: '',
      config_revision: 0,
      config_conflict: 0,
      created_at: now,
      updated_at: now,
    };
    this.deps.sites.insert(row);
    await this.applyRow(row);
    return rowToSite(row);
  }

  async updateSite(id: string, input: CreateSiteRequest): Promise<Site> {
    return this.withSiteLock(id, async () => {
      const row = this.getRow(id);
      const spec = this.normalizeInput(input);
      const duplicate = this.deps.sites.findByNodeAndName(row.node_id, spec.name);
      if (duplicate && duplicate.id !== id) {
        throw new AppError(409, 'site_name_exists', `该节点已存在同名站点: ${spec.name}`);
      }
      this.validateCert(spec.ssl, spec.certificateId, spec.domains);
      row.name = spec.name;
      row.domains_json = JSON.stringify(spec.domains);
      row.site_type = spec.type;
      row.root = spec.root;
      row.upstream = spec.upstream;
      row.ssl = spec.ssl ? 1 : 0;
      row.certificate_id = spec.certificateId;
      row.config_revision += 1;
      row.updated_at = Date.now();
      if (row.enabled === 1) {
        row.status = 'pending';
        row.last_error = '';
        this.deps.sites.update(row);
        await this.applyRow(row);
      } else {
        row.status = 'disabled';
        row.last_error = '';
        this.deps.sites.update(row);
      }
      return rowToSite(row);
    });
  }

  private async applyRow(row: SiteRow): Promise<void> {
    if (row.custom_config !== null) {
      let preview: SiteConfigPreview;
      try {
        preview = await this.previewSite(
          row.node_id,
          this.specFromRow(row),
          row.ssl === 1 ? row.certificate_id : null,
        );
      } catch (error) {
        throw this.markApplyError(row, error, 'site_apply_failed', '站点配置应用失败');
      }
      const merged = mergeSiteConfig(row.custom_base_config, row.custom_config, preview.content);
      if (!merged.ok || merged.content === null) {
        if (row.config_conflict !== 1) row.config_revision += 1;
        row.config_conflict = 1;
        row.status = 'error';
        row.last_error = CONFLICT_MESSAGE;
        row.updated_at = Date.now();
        this.deps.sites.update(row);
        throw new AppError(409, 'site_config_conflict', CONFLICT_MESSAGE);
      }
      const nextCustom = merged.content === preview.content ? null : merged.content;
      if (
        row.custom_base_config !== preview.content ||
        row.custom_config !== nextCustom ||
        row.config_conflict !== 0
      ) {
        row.config_revision += 1;
      }
      row.custom_base_config = preview.content;
      row.custom_config = nextCustom;
      row.config_conflict = 0;
    }

    let certificate: CertificatePayload | null;
    try {
      certificate = this.certificateForRow(row);
    } catch (error) {
      throw this.markApplyError(row, error, 'site_apply_failed', '站点配置应用失败');
    }
    try {
      if (row.custom_config !== null) {
        await this.callContent(row, row.custom_config, certificate);
      } else {
        await this.callGenerated(row, certificate);
      }
      row.status = 'applied';
      row.last_error = '';
    } catch (error) {
      throw this.markApplyError(row, error, 'site_apply_failed', '站点配置应用失败');
    }
    row.updated_at = Date.now();
    this.deps.sites.update(row);
  }

  async applySite(id: string): Promise<Site> {
    return this.withSiteLock(id, async () => {
      const row = this.getRow(id);
      if (row.enabled !== 1) throw new AppError(400, 'invalid_state', '站点已停用，请先启用');
      row.status = 'pending';
      row.last_error = '';
      row.updated_at = Date.now();
      this.deps.sites.update(row);
      await this.applyRow(row);
      return rowToSite(row);
    });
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
    return this.withSiteLock(id, async () => {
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
    });
  }

  async deleteSite(id: string): Promise<void> {
    await this.withSiteLock(id, async () => {
      const row = this.getRow(id);
      if (row.enabled === 1) await this.removeFromAgent(row);
      this.deps.sites.delete(id);
    });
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

  async getSiteConfig(id: string): Promise<SiteConfigView> {
    const row = this.getRow(id);
    const preview = await this.previewSite(
      row.node_id,
      this.specFromRow(row),
      row.ssl === 1 ? row.certificate_id : null,
    );
    let effective: string | null = preview.content;
    let conflict = false;

    if (row.custom_config !== null) {
      const merged = mergeSiteConfig(row.custom_base_config, row.custom_config, preview.content);
      if (!merged.ok || merged.content === null) {
        conflict = true;
        effective = null;
      } else {
        effective = merged.content;
      }
    }

    return {
      siteId: row.id,
      engine: preview.engine,
      generated: preview.content,
      custom: row.custom_config,
      effective,
      baseHash: configHash(preview.content),
      revision: row.config_revision,
      conflict,
      updatedAt: row.updated_at,
    };
  }

  async saveSiteConfig(id: string, input: SaveSiteConfigRequest): Promise<Site> {
    return this.withSiteLock(id, async () => {
      const row = this.getRow(id);
      if (row.enabled !== 1) throw new AppError(400, 'invalid_state', '站点已停用，请先启用');
      if (row.config_revision !== input.expectedRevision) {
        throw new AppError(409, 'site_config_stale', '配置已被其他操作更新，请重新加载');
      }
      const contentError = validateConfigContent(input.content);
      if (contentError) throw new AppError(400, 'invalid_params', contentError);
      const preview = await this.previewSite(
        row.node_id,
        this.specFromRow(row),
        row.ssl === 1 ? row.certificate_id : null,
      );
      if (configHash(preview.content) !== input.baseHash) {
        throw new AppError(409, 'site_config_stale', '自动生成配置已变化，请重新加载后再编辑');
      }
      const certificate = this.certificateForRow(row);
      try {
        await this.callContent(row, input.content, certificate);
      } catch (error) {
        throw this.wrapApplyError(error, '站点配置应用失败');
      }

      const hasCustom = input.content !== preview.content;
      row.custom_config = hasCustom ? input.content : null;
      row.custom_base_config = hasCustom ? preview.content : '';
      row.config_conflict = 0;
      row.config_revision += 1;
      row.status = 'applied';
      row.last_error = '';
      row.updated_at = Date.now();
      this.deps.sites.update(row);
      return rowToSite(row);
    });
  }

  async resetSiteConfig(id: string, input: ResetSiteConfigRequest): Promise<Site> {
    return this.withSiteLock(id, async () => {
      const row = this.getRow(id);
      if (row.enabled !== 1) throw new AppError(400, 'invalid_state', '站点已停用，请先启用');
      if (row.config_revision !== input.expectedRevision) {
        throw new AppError(409, 'site_config_stale', '配置已被其他操作更新，请重新加载');
      }
      const preview = await this.previewSite(
        row.node_id,
        this.specFromRow(row),
        row.ssl === 1 ? row.certificate_id : null,
      );
      const certificate = this.certificateForRow(row);
      try {
        await this.callContent(row, preview.content, certificate);
      } catch (error) {
        throw this.wrapApplyError(error, '站点配置应用失败');
      }
      row.custom_config = null;
      row.custom_base_config = '';
      row.config_conflict = 0;
      row.config_revision += 1;
      row.status = 'applied';
      row.last_error = '';
      row.updated_at = Date.now();
      this.deps.sites.update(row);
      return rowToSite(row);
    });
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
