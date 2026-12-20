import { readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import {
  AppCatalogSchema,
  DockerComposeActionResultSchema,
  DockerComposeListResultSchema,
  type AppCatalogItem,
  type AppCatalogResponse,
  type AppParam,
  type InstallAppRequest,
  type InstalledApp,
  type InstalledAppStatus,
} from '@xekipanel/protocol';
import type { MasterConfig } from '../config/index.js';
import type { NodeAppRepository, NodeAppRow } from '../db/repositories/node-apps.js';
import { AppError, isAppError } from '../errors.js';
import type { AgentGateway } from '../realtime/agent-gateway.js';
import type { NodeService } from './node-service.js';
import type { DnsFetch } from './dns-providers.js';

type ParamValue = string | number;

const PROJECT_NAME_PATTERN = /^[a-z0-9][a-z0-9_-]{0,62}$/;
const PATH_PATTERN = /^(\/[A-Za-z0-9._@+-]+)+\/?$/;
const COMPOSE_TIMEOUT_MS = 330_000;

export function validateAppParam(param: AppParam, raw: ParamValue | undefined): ParamValue {
  const value = raw === undefined || (typeof raw === 'string' && raw.trim() === '' && param.type !== 'password') ? param.default : raw;
  if (value === undefined || value === null) {
    if (param.required) throw new AppError(400, 'invalid_params', `缺少参数: ${param.label}`);
    return '';
  }
  if (typeof value === 'string' && value.length === 0 && param.required) {
    throw new AppError(400, 'invalid_params', `缺少参数: ${param.label}`);
  }
  if (param.type === 'number' || param.type === 'port') {
    const text = String(value).trim();
    const num = typeof value === 'number' ? value : text === '' ? Number.NaN : Number(text);
    if (!Number.isInteger(num)) throw new AppError(400, 'invalid_params', `${param.label} 必须是整数`);
    const min = param.min ?? (param.type === 'port' ? 1 : Number.MIN_SAFE_INTEGER);
    const max = param.max ?? (param.type === 'port' ? 65535 : Number.MAX_SAFE_INTEGER);
    if (num < min || num > max) throw new AppError(400, 'invalid_params', `${param.label} 必须在 ${min}-${max} 之间`);
    return num;
  }
  const text = String(value);
  if (text.length > 512) throw new AppError(400, 'invalid_params', `${param.label} 过长`);
  if (/[\x00-\x1f\x7f]/.test(text)) throw new AppError(400, 'invalid_params', `${param.label} 包含非法字符`);
  if (param.type === 'path') {
    if (!PATH_PATTERN.test(text) || text.split('/').some((segment) => segment === '..' || segment === '.')) {
      throw new AppError(400, 'invalid_params', `${param.label} 必须是绝对路径且不能包含 . 或 ..`);
    }
    return text;
  }
  if (param.type === 'select') {
    if (!(param.options ?? []).some((option) => option.value === text)) {
      throw new AppError(400, 'invalid_params', `${param.label} 的取值不在可选范围内`);
    }
    return text;
  }
  if (param.type === 'password' && text.length > 128) throw new AppError(400, 'invalid_params', `${param.label} 过长`);
  return text;
}

function renderYamlValue(param: AppParam, value: ParamValue): string {
  if (param.type === 'number' || param.type === 'port') return String(value);
  // Placeholders are written inside double quotes in compose templates; escape only the string body.
  return String(value).replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

export function renderComposeTemplate(item: AppCatalogItem, rawParams: Record<string, ParamValue>): { compose: string; params: string } {
  const definitions = new Map(item.params.map((param) => [param.key, param]));
  for (const key of Object.keys(rawParams)) {
    if (!definitions.has(key)) throw new AppError(400, 'invalid_params', `未知参数: ${key}`);
  }
  const resolved: Record<string, ParamValue> = {};
  for (const param of item.params) {
    resolved[param.key] = validateAppParam(param, rawParams[param.key]);
  }
  let output = item.compose;
  output = output.replace(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g, (_match, key: string) => {
    const param = definitions.get(key);
    if (!param) throw new AppError(500, 'invalid_catalog', `应用模板引用了未定义的参数: ${key}`);
    return renderYamlValue(param, resolved[key] ?? '');
  });
  if (/\{\{[^}]+\}\}/.test(output)) {
    throw new AppError(500, 'invalid_catalog', '应用 Compose 模板包含无法解析的占位符');
  }
  return { compose: output, params: JSON.stringify(resolved) };
}

interface CatalogCache {
  fetchedAt: number;
  apps: AppCatalogItem[];
}

function parseCatalog(raw: string, origin: string): AppCatalogItem[] {
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    throw new AppError(502, 'invalid_catalog', `应用列表 ${origin} 不是有效的 JSON`);
  }
  const parsed = AppCatalogSchema.safeParse(json);
  if (!parsed.success) {
    throw new AppError(502, 'invalid_catalog', `应用列表 ${origin} 格式无效: ${parsed.error.issues[0]?.message ?? 'schema error'}`);
  }
  const seen = new Set<string>();
  for (const app of parsed.data.apps) {
    if (seen.has(app.id)) throw new AppError(502, 'invalid_catalog', `应用列表包含重复的应用 ID: ${app.id}`);
    seen.add(app.id);
  }
  return parsed.data.apps;
}

function rowToInstalled(row: NodeAppRow, status: InstalledAppStatus): InstalledApp {
  let params: Record<string, ParamValue> = {};
  try {
    const parsed = JSON.parse(row.params_json) as unknown;
    if (parsed && typeof parsed === 'object') {
      params = Object.fromEntries(
        Object.entries(parsed as Record<string, unknown>).filter(
          (entry): entry is [string, ParamValue] => typeof entry[1] === 'string' || typeof entry[1] === 'number',
        ),
      );
    }
  } catch {
    params = {};
  }
  return {
    id: row.id,
    nodeId: row.node_id,
    appId: row.app_id,
    appName: row.app_name,
    category: row.category,
    projectName: row.project_name,
    params,
    status,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export class AppCatalogService {
  private cache: CatalogCache | null = null;
  private inflight: Promise<AppCatalogResponse> | null = null;

  constructor(
    private readonly deps: {
      apps: NodeAppRepository;
      nodes: NodeService;
      agents: AgentGateway;
      config: MasterConfig['apps'];
      fetchImpl?: DnsFetch;
    },
  ) {}

  private get fetchImpl(): DnsFetch {
    return this.deps.fetchImpl ?? fetch;
  }

  async getCatalog(forceRefresh = false): Promise<AppCatalogResponse> {
    if (this.deps.config.source === 'local') {
      return this.loadLocal();
    }
    const ttlMs = this.deps.config.cache_ttl_seconds * 1000;
    if (!forceRefresh && this.cache && Date.now() - this.cache.fetchedAt < ttlMs) {
      return { source: 'remote', loadedAt: this.cache.fetchedAt, apps: this.cache.apps };
    }
    if (this.inflight) return this.inflight;
    this.inflight = this.loadRemote(forceRefresh).finally(() => {
      this.inflight = null;
    });
    return this.inflight;
  }

  private async loadLocal(): Promise<AppCatalogResponse> {
    let raw: string;
    try {
      raw = await readFile(this.deps.config.local_path, 'utf8');
    } catch {
      throw new AppError(502, 'catalog_unavailable', `无法读取本地应用列表: ${this.deps.config.local_path}`);
    }
    return { source: 'local', loadedAt: Date.now(), apps: parseCatalog(raw, this.deps.config.local_path) };
  }

  private async loadRemote(forceRefresh: boolean): Promise<AppCatalogResponse> {
    try {
      const response = await this.fetchImpl(this.deps.config.remote_url, {
        headers: { Accept: 'application/json', 'User-Agent': 'XekiPanel' },
        signal: AbortSignal.timeout(this.deps.config.timeout_seconds * 1000),
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const raw = await response.text();
      const apps = parseCatalog(raw, this.deps.config.remote_url);
      this.cache = { fetchedAt: Date.now(), apps };
      return { source: 'remote', loadedAt: this.cache.fetchedAt, apps };
    } catch (error) {
      if (isAppError(error)) throw error;
      if (!forceRefresh && this.cache) {
        return { source: 'remote', loadedAt: this.cache.fetchedAt, apps: this.cache.apps };
      }
      if (this.cache && forceRefresh) {
        // Serve the last good catalog instead of breaking the store when the upstream is briefly unreachable.
        return { source: 'remote', loadedAt: this.cache.fetchedAt, apps: this.cache.apps };
      }
      const message = error instanceof Error ? error.message : '网络错误';
      throw new AppError(502, 'catalog_unavailable', `拉取应用列表失败: ${message}`);
    }
  }

  async install(nodeId: string, input: InstallAppRequest): Promise<{ app: InstalledApp; output: string }> {
    this.deps.nodes.getNode(nodeId);
    const catalog = await this.getCatalog(false);
    const item = catalog.apps.find((app) => app.id === input.appId);
    if (!item) throw new AppError(404, 'app_not_found', '应用不存在或已下架');
    const projectName = input.projectName?.trim() || `app-${item.id}`;
    if (!PROJECT_NAME_PATTERN.test(projectName)) throw new AppError(400, 'invalid_params', '项目名仅允许小写字母、数字、下划线和短横线');
    const duplicate = this.deps.apps.findByNodeAndProject(nodeId, projectName);
    if (duplicate) throw new AppError(409, 'project_exists', `该项目名已被使用: ${projectName}`);
    const rendered = renderComposeTemplate(item, input.params ?? {});
    const raw = await this.deps.agents.call(
      nodeId,
      'docker.compose.deploy',
      { name: projectName, content: rendered.compose },
      COMPOSE_TIMEOUT_MS,
    );
    const parsed = DockerComposeActionResultSchema.safeParse(raw);
    if (!parsed.success) throw new AppError(502, 'invalid_agent_response', '节点返回了无效的部署结果');
    const now = Date.now();
    const row: NodeAppRow = {
      id: randomUUID(),
      node_id: nodeId,
      app_id: item.id,
      app_name: item.name,
      category: item.category,
      project_name: projectName,
      params_json: rendered.params,
      created_at: now,
      updated_at: now,
    };
    this.deps.apps.insert(row);
    return { app: rowToInstalled(row, 'running'), output: parsed.data.output };
  }

  private async composeStatuses(nodeId: string): Promise<Map<string, InstalledAppStatus>> {
    const statuses = new Map<string, InstalledAppStatus>();
    if (!this.deps.agents.isOnline(nodeId)) return statuses;
    try {
      const raw = await this.deps.agents.call(nodeId, 'docker.compose.list', {}, 25_000);
      const parsed = DockerComposeListResultSchema.safeParse(raw);
      if (!parsed.success) return statuses;
      for (const project of parsed.data.items) {
        statuses.set(project.name, project.status);
      }
    } catch {
      // Status is best-effort; the installed list still renders with unknown status.
    }
    return statuses;
  }

  async listInstalled(nodeId: string): Promise<InstalledApp[]> {
    this.deps.nodes.getNode(nodeId);
    const rows = this.deps.apps.listByNode(nodeId);
    const statuses = await this.composeStatuses(nodeId);
    return rows.map((row) => rowToInstalled(row, statuses.get(row.project_name) ?? 'unknown'));
  }

  private getInstalledRow(id: string): NodeAppRow {
    const row = this.deps.apps.findById(id);
    if (!row) throw new AppError(404, 'not_found', '已安装应用不存在');
    return row;
  }

  async appAction(id: string, action: 'up' | 'stop' | 'down'): Promise<{ ok: true; output: string }> {
    const row = this.getInstalledRow(id);
    const raw = await this.deps.agents.call(row.node_id, `docker.compose.${action}`, { name: row.project_name }, COMPOSE_TIMEOUT_MS);
    const parsed = DockerComposeActionResultSchema.safeParse(raw);
    if (!parsed.success) throw new AppError(502, 'invalid_agent_response', '节点返回了无效的操作结果');
    return { ok: true, output: parsed.data.output };
  }

  async uninstall(id: string): Promise<void> {
    const row = this.getInstalledRow(id);
    if (this.deps.agents.isOnline(row.node_id)) {
      try {
        await this.deps.agents.call(row.node_id, 'docker.compose.down', { name: row.project_name }, COMPOSE_TIMEOUT_MS);
      } catch (error) {
        if (!(isAppError(error) && error.code === 'not_found')) throw error;
      }
    }
    this.deps.apps.delete(id);
  }
}
