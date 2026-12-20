import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { parse as parseToml } from 'smol-toml';
import { z } from 'zod';

const httpUrl = z
  .string()
  .trim()
  .max(500)
  .refine((value) => {
    try {
      const url = new URL(value);
      return url.protocol === 'http:' || url.protocol === 'https:';
    } catch {
      return false;
    }
  }, 'must be an http(s) URL');

const ServerConfigSchema = z
  .object({
    host: z.string().trim().min(1).default('0.0.0.0'),
    port: z.number().int().min(1).max(65535).default(8080),
    public_url: z.union([z.literal(''), httpUrl]).default(''),
    web_dir: z.string().trim().min(1).default('../apps/web/dist'),
    trust_proxy: z.boolean().default(false),
    cors_origins: z.array(httpUrl).max(32).default([]),
  })
  .strict();

const SecurityConfigSchema = z
  .object({
    jwt_secret: z.union([z.literal(''), z.string().min(32).max(512)]).default(''),
    token_ttl_hours: z.number().int().min(1).max(168).default(12),
    login_rate_limit_max: z.number().int().min(3).max(1000).default(10),
    login_rate_limit_window_minutes: z.number().int().min(1).max(1440).default(5),
  })
  .strict();

const DatabaseConfigSchema = z
  .object({
    driver: z.literal('sqlite').default('sqlite'),
    path: z.string().trim().min(1).default('../data/xekipanel.db'),
  })
  .strict();

const TelemetryConfigSchema = z
  .object({
    persist_interval_ms: z.number().int().min(500).max(60_000).default(5000),
    raw_hot_window_minutes: z.number().int().min(5).max(1440).default(15),
    rollup_bucket_minutes: z.number().int().min(1).max(60).default(5),
    rollup_retention_days: z.number().int().min(1).max(3650).default(30),
    maintenance_interval_seconds: z.number().int().min(10).max(3600).default(60),
    max_history_points: z.number().int().min(60).max(2000).default(240),
  })
  .strict();

const RegistrationConfigSchema = z
  .object({
    token_ttl_minutes: z.number().int().min(5).max(1440).default(30),
  })
  .strict();

const AgentConfigSchema = z
  .object({
    binary_dir: z.string().trim().min(1).default('../apps/master/agent-dist'),
  })
  .strict();

const AlertsConfigSchema = z
  .object({
    enabled: z.boolean().default(false),
    evaluation_interval_seconds: z.number().int().min(2).max(300).default(5),
  })
  .strict();

const TasksConfigSchema = z
  .object({
    scheduler_interval_seconds: z.number().int().min(5).max(300).default(15),
    execution_history_limit: z.number().int().min(10).max(1000).default(200),
  })
  .strict();

const AppsConfigSchema = z
  .object({
    source: z.enum(['remote', 'local']).default('remote'),
    remote_url: httpUrl.default('https://raw.githubusercontent.com/XekiNetworks/XekiPanel/main/catalog/apps.json'),
    local_path: z.string().trim().min(1).default('../catalog/apps.json'),
    timeout_seconds: z.number().int().min(1).max(30).default(10),
    cache_ttl_seconds: z.number().int().min(0).max(86400).default(300),
  })
  .strict();

const CertificatesConfigSchema = z
  .object({
    directory_url: httpUrl.default('https://acme-v02.api.letsencrypt.org/directory'),
    email: z.union([z.literal(''), z.string().trim().email().max(200)]).default(''),
    renew_before_days: z.number().int().min(1).max(90).default(30),
    check_interval_hours: z.number().int().min(1).max(168).default(12),
    propagation_timeout_seconds: z.number().int().min(5).max(600).default(120),
    propagation_poll_seconds: z.number().int().min(1).max(60).default(5),
  })
  .strict();

const LogConfigSchema = z
  .object({
    level: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  })
  .strict();

const MasterConfigSchema = z
  .object({
    server: ServerConfigSchema,
    security: SecurityConfigSchema,
    database: DatabaseConfigSchema,
    telemetry: TelemetryConfigSchema,
    registration: RegistrationConfigSchema,
    agent: AgentConfigSchema,
    tasks: TasksConfigSchema,
    apps: AppsConfigSchema,
    certificates: CertificatesConfigSchema,
    alerts: AlertsConfigSchema,
    log: LogConfigSchema,
  })
  .strict();

export type MasterConfig = z.infer<typeof MasterConfigSchema>;

export interface LoadedConfig {
  config: MasterConfig;
  configPath: string;
  baseDir: string;
}

const SECTION_KEYS = [
  'server',
  'security',
  'database',
  'telemetry',
  'registration',
  'agent',
  'tasks',
  'apps',
  'certificates',
  'alerts',
  'log',
] as const;

function withSectionDefaults(raw: Record<string, unknown>): Record<string, unknown> {
  const merged: Record<string, unknown> = {};
  for (const key of SECTION_KEYS) merged[key] = {};
  for (const [key, value] of Object.entries(raw)) merged[key] = value;
  return merged;
}

export function loadMasterConfig(explicitPath?: string): LoadedConfig {
  const configPath = path.resolve(explicitPath ?? process.env.XEKIPANEL_MASTER_CONFIG ?? 'config/master.toml');
  if (!existsSync(configPath)) {
    throw new Error(`Master config not found: ${configPath}`);
  }

  let raw: Record<string, unknown>;
  try {
    raw = parseToml(readFileSync(configPath, 'utf8')) as Record<string, unknown>;
  } catch (error) {
    throw new Error(`Failed to parse ${configPath}: ${(error as Error).message}`);
  }

  const parsed = MasterConfigSchema.safeParse(withSectionDefaults(raw));
  if (!parsed.success) {
    const details = parsed.error.issues
      .map((issue) => `${issue.path.join('.') || '<root>'}: ${issue.message}`)
      .join('; ');
    throw new Error(`Invalid master config ${configPath}: ${details}`);
  }

  const config = parsed.data;
  const baseDir = path.dirname(configPath);
  config.database.path = path.resolve(baseDir, config.database.path);
  config.agent.binary_dir = path.resolve(baseDir, config.agent.binary_dir);
  config.server.web_dir = path.resolve(baseDir, config.server.web_dir);
  config.apps.local_path = path.resolve(baseDir, config.apps.local_path);
  const appsSourceOverride = process.env.XEKIPANEL_APPS_SOURCE?.trim();
  if (appsSourceOverride) {
    if (appsSourceOverride !== 'local' && appsSourceOverride !== 'remote') {
      throw new Error('XEKIPANEL_APPS_SOURCE must be local or remote');
    }
    config.apps.source = appsSourceOverride;
  }
  if (process.env.XEKIPANEL_APPS_LOCAL_PATH?.trim()) {
    config.apps.local_path = path.resolve(baseDir, process.env.XEKIPANEL_APPS_LOCAL_PATH.trim());
  }
  if (process.env.XEKIPANEL_MASTER_PUBLIC_URL) {
    const parsedPublicUrl = httpUrl.safeParse(process.env.XEKIPANEL_MASTER_PUBLIC_URL);
    if (!parsedPublicUrl.success) {
      throw new Error('XEKIPANEL_MASTER_PUBLIC_URL must be an http(s) URL');
    }
    config.server.public_url = parsedPublicUrl.data;
  }
  config.server.public_url = config.server.public_url.replace(/\/+$/, '');
  if (process.env.XEKIPANEL_MASTER_JWT_SECRET) {
    const envSecret = process.env.XEKIPANEL_MASTER_JWT_SECRET;
    if (envSecret.length < 32) {
      throw new Error('XEKIPANEL_MASTER_JWT_SECRET must be at least 32 characters');
    }
    config.security.jwt_secret = envSecret;
  }

  return { config, configPath, baseDir };
}
