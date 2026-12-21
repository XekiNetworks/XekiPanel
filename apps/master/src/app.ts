import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import cors from '@fastify/cors';
import jwt from '@fastify/jwt';
import rateLimit from '@fastify/rate-limit';
import fastifyStatic from '@fastify/static';
import Fastify, { type FastifyBaseLogger, type FastifyInstance } from 'fastify';
import { Server as SocketIOServer } from 'socket.io';
import { ZodError } from 'zod';
import { AGENT_NAMESPACE, CLIENT_NAMESPACE } from '@xekipanel/protocol';
import type { MasterConfig } from './config/index.js';
import { SqliteDatabase } from './db/database.js';
import { migrate } from './db/migrate.js';
import { AlertRepository } from './db/repositories/alerts.js';
import { AuditLogRepository } from './db/repositories/audit-logs.js';
import { BackupRepository } from './db/repositories/backups.js';
import { CertificateRepository } from './db/repositories/certificates.js';
import { DatabaseInstanceRepository } from './db/repositories/databases.js';
import { NodeAppRepository } from './db/repositories/node-apps.js';
import { NodeRepository } from './db/repositories/nodes.js';
import { RegistrationTokenRepository } from './db/repositories/registration-tokens.js';
import { SettingsRepository } from './db/repositories/settings.js';
import { SiteRepository } from './db/repositories/sites.js';
import { TaskRepository } from './db/repositories/tasks.js';
import { TelemetryRepository } from './db/repositories/telemetry.js';
import { UserRepository } from './db/repositories/users.js';
import { AppError, isAppError } from './errors.js';
import { AgentGateway } from './realtime/agent-gateway.js';
import { RealtimeBus } from './realtime/bus.js';
import { ClientGateway, type JwtUserPayload } from './realtime/client-gateway.js';
import { registerAdminRoutes } from './routes/admin.js';
import { registerAlertRoutes } from './routes/alerts.js';
import { registerAppRoutes } from './routes/apps.js';
import { registerAuthRoutes } from './routes/auth.js';
import { registerBackupRoutes } from './routes/backups.js';
import { registerBatchRoutes } from './routes/batch.js';
import { registerCertificateRoutes } from './routes/certificates.js';
import { registerDatabaseRoutes } from './routes/databases.js';
import { registerDockerRoutes } from './routes/docker.js';
import { registerFileRoutes } from './routes/files.js';
import { registerNodeRoutes } from './routes/nodes.js';
import { registerSecurityRoutes } from './routes/security.js';
import { registerServiceRoutes } from './routes/services.js';
import { registerSiteRoutes } from './routes/sites.js';
import { registerSystemRoutes } from './routes/system.js';
import { registerTaskRoutes } from './routes/tasks.js';
import { AlertService } from './services/alert-service.js';
import { AppCatalogService } from './services/app-catalog-service.js';
import { AuditService } from './services/audit-service.js';
import { AuthService } from './services/auth-service.js';
import { BackupService } from './services/backup-service.js';
import { BatchService } from './services/batch-service.js';
import { CertificateService } from './services/certificate-service.js';
import { DatabaseService } from './services/database-service.js';
import { NodeService } from './services/node-service.js';
import { SiteService } from './services/site-service.js';
import { TaskService } from './services/task-service.js';
import { TelemetryService } from './services/telemetry-service.js';

export interface AppContext {
  config: MasterConfig;
  db: SqliteDatabase;
  authService: AuthService;
  nodeService: NodeService;
  telemetryService: TelemetryService;
  agentGateway: AgentGateway;
  clientGateway: ClientGateway;
  taskService: TaskService;
  taskRepository: TaskRepository;
  siteService: SiteService;
  certificateService: CertificateService;
  databaseService: DatabaseService;
  appCatalogService: AppCatalogService;
  auditService: AuditService;
  alertService: AlertService;
  batchService: BatchService;
  backupService: BackupService;
  bus: RealtimeBus;
  userRepository: UserRepository;
}

export interface BuiltApp {
  app: FastifyInstance;
  io: SocketIOServer;
  ctx: AppContext;
}

const RATE_LIMIT_WINDOW_MS = 60_000;

async function ensureBootstrapAdmin(authService: AuthService, log: FastifyBaseLogger): Promise<void> {
  const username = process.env.XEKIPANEL_ADMIN_USERNAME?.trim();
  const password = process.env.XEKIPANEL_ADMIN_PASSWORD;
  if (!username && !password) return;
  if (!username || !password) {
    log.warn('Both XEKIPANEL_ADMIN_USERNAME and XEKIPANEL_ADMIN_PASSWORD are required to bootstrap an admin');
    return;
  }
  try {
    const result = await authService.createAdmin(username, password);
    log.info({ username: result.user.username, created: result.created }, 'bootstrap admin ensured');
  } catch (error) {
    if (isAppError(error) && error.code === 'user_exists') {
      log.info({ username }, 'bootstrap admin already exists');
      return;
    }
    throw error;
  }
}

export async function createApp(config: MasterConfig): Promise<BuiltApp> {
  const db = new SqliteDatabase(config.database.path);
  migrate(db);

  const users = new UserRepository(db);
  const settings = new SettingsRepository(db);
  const nodeRepo = new NodeRepository(db);
  const tokenRepo = new RegistrationTokenRepository(db);
  const telemetryRepo = new TelemetryRepository(db);
  const taskRepo = new TaskRepository(db);
  const siteRepo = new SiteRepository(db);
  const certificateRepo = new CertificateRepository(db);
  const databaseRepo = new DatabaseInstanceRepository(db);
  const nodeAppRepo = new NodeAppRepository(db);
  const auditLogRepo = new AuditLogRepository(db);
  const alertRepo = new AlertRepository(db);
  const backupRepo = new BackupRepository(db);

  const authService = new AuthService(users, settings, config.security.jwt_secret);
  const auditService = new AuditService(auditLogRepo);
  const nodeService = new NodeService(db, nodeRepo, tokenRepo, config.registration.token_ttl_minutes);
  const bus = new RealtimeBus();
  const telemetryService = new TelemetryService(telemetryRepo, bus, {
    persistIntervalMs: config.telemetry.persist_interval_ms,
    rawHotWindowMinutes: config.telemetry.raw_hot_window_minutes,
    rollupBucketMinutes: config.telemetry.rollup_bucket_minutes,
    rollupRetentionDays: config.telemetry.rollup_retention_days,
    maxHistoryPoints: config.telemetry.max_history_points,
  });

  nodeService.markAllOffline(Date.now());

  const app = Fastify({
    logger: { level: config.log.level },
    trustProxy: config.server.trust_proxy,
    bodyLimit: 1024 * 1024,
    // Upgraded WebSocket connections are invisible to Node's HTTP close tracking; Fastify must destroy them on close.
    forceCloseConnections: true,
  });

  app.decorateRequest('authUser', null);
  // File uploads stream straight to the node: keep the raw request stream instead of buffering it in memory.
  app.addContentTypeParser('application/octet-stream', (_request, payload, done) => {
    done(null, payload);
  });

  if (config.server.cors_origins.length > 0) {
    await app.register(cors, {
      origin: config.server.cors_origins,
      methods: ['GET', 'POST', 'PATCH', 'DELETE', 'OPTIONS'],
    });
  }

  await app.register(jwt, {
    secret: authService.getJwtSecret(),
    sign: { expiresIn: config.security.token_ttl_hours * 3600 },
  });

  await app.register(rateLimit, {
    global: false,
    errorResponseBuilder: () => ({ error: { code: 'rate_limited', message: '请求过于频繁，请稍后再试' } }),
  });

  app.decorate('authenticate', async (request, reply) => {
    try {
      await request.jwtVerify();
    } catch {
      return reply.code(401).send({ error: { code: 'unauthorized', message: '未登录或登录已过期' } });
    }
    if (request.user.typ === 'download') {
      return reply.code(401).send({ error: { code: 'unauthorized', message: '未登录或登录已过期' } });
    }
    const user = authService.findUser(request.user.sub);
    if (!user) {
      return reply.code(401).send({ error: { code: 'unauthorized', message: '未登录或登录已过期' } });
    }
    // Authorize against the canonical route pattern, never the raw request URL: Fastify matches routes
    // after percent-decoding (e.g. /api/%75sers -> /api/users) while request.url keeps the encoded form.
    const routeUrl = (request as unknown as { routeOptions?: { url?: string } }).routeOptions?.url ?? '';
    if (user.role !== 'admin') {
      const adminOnly =
        routeUrl.startsWith('/api/users') ||
        routeUrl.startsWith('/api/audit-logs') ||
        routeUrl.startsWith('/api/alerts/channels');
      // Unknown route context is fail-closed for non-admins.
      if (adminOnly || routeUrl === '') {
        return reply.code(403).send({ error: { code: 'permission_denied', message: '权限不足' } });
      }
      if (user.role === 'viewer') {
        const method = request.method.toUpperCase();
        const selfService = routeUrl.startsWith('/api/auth/2fa');
        if (method !== 'GET' && method !== 'HEAD' && !selfService) {
          return reply.code(403).send({ error: { code: 'permission_denied', message: '只读账户不能执行此操作' } });
        }
      }
    }
    request.authUser = user;
  });

  app.setErrorHandler((error, request, reply) => {
    if (isAppError(error)) {
      return reply.code(error.statusCode).send({ error: { code: error.code, message: error.message } });
    }
    if (error instanceof ZodError) {
      return reply.code(400).send({ error: { code: 'validation_error', message: '请求参数无效' } });
    }
    const fastifyError = error as { statusCode?: unknown; validation?: unknown };
    const statusCode =
      typeof fastifyError.statusCode === 'number' && fastifyError.statusCode >= 400 ? fastifyError.statusCode : 500;
    if (fastifyError.validation) {
      return reply.code(400).send({ error: { code: 'validation_error', message: '请求参数无效' } });
    }
    if (statusCode === 401) {
      return reply.code(401).send({ error: { code: 'unauthorized', message: '未登录或登录已过期' } });
    }
    if (statusCode === 429) {
      return reply.code(429).send({ error: { code: 'rate_limited', message: '请求过于频繁，请稍后再试' } });
    }
    if (statusCode === 400) {
      return reply.code(400).send({ error: { code: 'bad_request', message: '请求格式无效' } });
    }
    request.log.error({ err: error }, 'unhandled request error');
    return reply.code(statusCode).send({
      error: { code: 'internal_error', message: statusCode >= 500 ? '服务器内部错误' : '请求失败' },
    });
  });

  app.addHook('onResponse', async (request, reply) => {
    const method = request.method.toUpperCase();
    if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') return;
    const pathname = request.url.split('?')[0] ?? '';
    if (!pathname.startsWith('/api/') || pathname === '/api/auth/login') return;
    const user = request.authUser;
    if (!user) return;
    const routeUrl = (request as unknown as { routeOptions?: { url?: string } }).routeOptions?.url ?? pathname;
    const params = request.params as Record<string, unknown> | undefined;
    const nodeId = params && typeof params.nodeId === 'string' ? params.nodeId : null;
    auditService.record({
      userId: user.id,
      username: user.username,
      role: user.role,
      action: `${method} ${routeUrl}`,
      method,
      path: pathname,
      statusCode: reply.statusCode,
      ip: request.ip,
      nodeId,
    });
  });

  registerSystemRoutes(app, { config, nodes: nodeService });
  registerAuthRoutes(app, { authService, config, auditService });

  const io = new SocketIOServer(app.server, {
    path: '/socket.io',
    serveClient: false,
    transports: ['websocket', 'polling'],
    maxHttpBufferSize: 1024 * 1024,
    pingInterval: 20_000,
    pingTimeout: 20_000,
    cors: config.server.cors_origins.length > 0 ? { origin: config.server.cors_origins, methods: ['GET', 'POST'] } : undefined,
  });

  const agentNsp = io.of(AGENT_NAMESPACE);
  const clientNsp = io.of(CLIENT_NAMESPACE);
  const agentGateway = new AgentGateway(agentNsp, nodeService, telemetryService, bus, app.log);
  const clientGateway = new ClientGateway(
    clientNsp,
    agentGateway,
    nodeService,
    telemetryService,
    bus,
    (token) => app.jwt.verify<JwtUserPayload>(token),
    (id) => authService.findUser(id),
    app.log,
  );
  agentGateway.register();
  clientGateway.register();

  const taskService = new TaskService(taskRepo, nodeService, agentGateway, bus, {
    schedulerIntervalSeconds: config.tasks.scheduler_interval_seconds,
    executionHistoryLimit: config.tasks.execution_history_limit,
  });

  const certificateService = new CertificateService({
    certificates: certificateRepo,
    sites: siteRepo,
    settings,
    nodes: nodeService,
    agents: agentGateway,
    config: config.certificates,
    logger: app.log,
  });
  const siteService = new SiteService({
    sites: siteRepo,
    certificates: certificateRepo,
    nodes: nodeService,
    agents: agentGateway,
  });
  const databaseService = new DatabaseService({
    instances: databaseRepo,
    nodes: nodeService,
    agents: agentGateway,
  });
  const appCatalogService = new AppCatalogService({
    apps: nodeAppRepo,
    nodes: nodeService,
    agents: agentGateway,
    config: config.apps,
  });
  const alertService = new AlertService({
    repo: alertRepo,
    nodes: nodeService,
    telemetry: telemetryService,
    config: config.alerts,
    logger: app.log,
  });
  const batchService = new BatchService({ nodes: nodeService, agents: agentGateway });
  const backupService = new BackupService({ repositories: backupRepo, nodes: nodeService, agents: agentGateway });

  registerNodeRoutes(app, { config, nodes: nodeService, telemetry: telemetryService, agentGateway, bus });
  registerFileRoutes(app, { nodes: nodeService, agents: agentGateway, authService });
  registerDockerRoutes(app, { nodes: nodeService, agents: agentGateway });
  registerTaskRoutes(app, { tasks: taskService });
  registerSiteRoutes(app, { sites: siteService });
  registerCertificateRoutes(app, { certificates: certificateService });
  registerDatabaseRoutes(app, { databases: databaseService, authService });
  registerAppRoutes(app, { catalog: appCatalogService });
  registerAdminRoutes(app, { authService, auditService, nodes: nodeService, agents: agentGateway, config });
  registerAlertRoutes(app, { alerts: alertService });
  registerSecurityRoutes(app, { nodes: nodeService, agents: agentGateway });
  registerServiceRoutes(app, { nodes: nodeService, agents: agentGateway });
  registerBatchRoutes(app, { batch: batchService });
  registerBackupRoutes(app, { backups: backupService });

  const webIndexPath = path.join(config.server.web_dir, 'index.html');
  const hasWeb = existsSync(webIndexPath);
  if (hasWeb) {
    await app.register(fastifyStatic, {
      root: path.join(config.server.web_dir, 'assets'),
      prefix: '/assets/',
      decorateReply: true,
      wildcard: true,
      index: false,
    });
    app.get('/favicon.svg', async (_request, reply) => {
      const faviconPath = path.join(config.server.web_dir, 'favicon.svg');
      if (!existsSync(faviconPath)) return reply.code(404).send();
      return reply.type('image/svg+xml').header('Cache-Control', 'public, max-age=3600').send(await readFile(faviconPath));
    });
  }

  app.setNotFoundHandler((request, reply) => {
    const isApi = request.url.startsWith('/api/') || request.url === '/api';
    const isSocket = request.url.startsWith('/socket.io');
    const acceptsHtml = request.headers.accept?.includes('text/html') ?? false;
    if (hasWeb && request.method === 'GET' && !isApi && !isSocket && acceptsHtml) {
      return readFile(webIndexPath, 'utf8').then((html) =>
        reply.header('Cache-Control', 'no-cache').type('text/html; charset=utf-8').send(html),
      );
    }
    return reply.code(404).send({ error: { code: 'not_found', message: '资源不存在' } });
  });

  await ensureBootstrapAdmin(authService, app.log);

  telemetryService.startMaintenance(config.telemetry.maintenance_interval_seconds * 1000, (error) => {
    app.log.error({ err: error }, 'telemetry maintenance failed');
  });
  taskService.startScheduler(app.log);
  certificateService.startRenewalScheduler(app.log);
  alertService.start();

  // preClose runs before Fastify waits for the HTTP server to drain. Upgraded WebSocket sockets are
  // not tracked by forceCloseConnections, so Socket.IO must close its engine here or shutdown deadlocks.
  app.addHook('preClose', async () => {
    agentNsp.disconnectSockets(true);
    clientNsp.disconnectSockets(true);
    io.engine.close();
  });

  app.addHook('onClose', async () => {
    taskService.stopScheduler();
    certificateService.stopRenewalScheduler();
    alertService.stop();
    telemetryService.stop();
    db.close();
  });

  const ctx: AppContext = {
    config,
    db,
    authService,
    nodeService,
    telemetryService,
    agentGateway,
    clientGateway,
    taskService,
    taskRepository: taskRepo,
    siteService,
    certificateService,
    databaseService,
    appCatalogService,
    auditService,
    alertService,
    batchService,
    backupService,
    bus,
    userRepository: users,
  };

  return { app, io, ctx };
}
