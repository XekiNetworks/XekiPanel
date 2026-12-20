import type { FastifyInstance } from 'fastify';
import {
  DisableTotpRequestSchema,
  EnableTotpRequestSchema,
  LoginSchema,
} from '@xekipanel/protocol';
import type { MasterConfig } from '../config/index.js';
import { AppError, isAppError } from '../errors.js';
import type { AuditService } from '../services/audit-service.js';
import type { AuthService } from '../services/auth-service.js';
import { parseWith } from './util.js';

export function registerAuthRoutes(
  app: FastifyInstance,
  deps: { authService: AuthService; config: MasterConfig; auditService: AuditService },
): void {
  const { authService, config, auditService } = deps;

  app.post(
    '/api/auth/login',
    {
      config: {
        rateLimit: {
          max: config.security.login_rate_limit_max,
          timeWindow: config.security.login_rate_limit_window_minutes * 60_000,
          keyGenerator: (request) => request.ip,
        },
      },
    },
    async (request) => {
      const parsed = LoginSchema.safeParse(request.body);
      if (!parsed.success) throw new AppError(400, 'validation_error', '请输入用户名和密码');
      let user;
      try {
        user = await authService.login(parsed.data);
      } catch (error) {
        auditService.record({
          userId: '',
          username: parsed.data.username,
          role: '',
          action: 'POST /api/auth/login',
          method: 'POST',
          path: '/api/auth/login',
          statusCode: isAppError(error) ? error.statusCode : 401,
          ip: request.ip,
          nodeId: null,
        });
        throw error;
      }
      const expiresInSeconds = config.security.token_ttl_hours * 3600;
      const token = app.jwt.sign(
        { sub: user.id, username: user.username, role: user.role },
        { expiresIn: expiresInSeconds },
      );
      auditService.record({
        userId: user.id,
        username: user.username,
        role: user.role,
        action: 'POST /api/auth/login',
        method: 'POST',
        path: '/api/auth/login',
        statusCode: 200,
        ip: request.ip,
        nodeId: null,
      });
      return {
        token,
        user,
        expiresAt: Date.now() + expiresInSeconds * 1000,
      };
    },
  );

  app.get('/api/auth/me', { preHandler: app.authenticate }, async (request) => {
    return { user: request.authUser };
  });

  app.post('/api/auth/2fa/setup', { preHandler: app.authenticate }, async (request) => {
    return authService.setupTotp(request.authUser!.id);
  });

  app.post('/api/auth/2fa/enable', { preHandler: app.authenticate }, async (request) => {
    const input = parseWith(EnableTotpRequestSchema, request.body ?? {}, '验证码无效');
    authService.enableTotp(request.authUser!.id, input.code);
    return { user: authService.findUser(request.authUser!.id) };
  });

  app.post('/api/auth/2fa/disable', { preHandler: app.authenticate }, async (request) => {
    const input = parseWith(DisableTotpRequestSchema, request.body ?? {}, '验证码无效');
    authService.disableTotp(request.authUser!.id, input.code);
    return { user: authService.findUser(request.authUser!.id) };
  });
}
