import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  AlertChannelInputSchema,
  AlertRuleInputSchema,
  AlertSilenceInputSchema,
} from '@xekipanel/protocol';
import type { AlertService } from '../services/alert-service.js';
import { parseQuery, parseWith } from './util.js';

const EventQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(200).optional().default(100),
  offset: z.coerce.number().int().min(0).max(100000).optional().default(0),
  status: z.enum(['firing', 'resolved']).optional(),
});

export function registerAlertRoutes(app: FastifyInstance, deps: { alerts: AlertService }): void {
  const { alerts } = deps;

  app.get('/api/alerts/status', { preHandler: app.authenticate }, async () => alerts.status());

  app.get('/api/alerts/events', { preHandler: app.authenticate }, async (request) => {
    const query = parseQuery(EventQuerySchema, request.query, '查询参数无效');
    return alerts.listEvents(query);
  });

  app.delete<{ Params: { eventId: string } }>(
    '/api/alerts/events/:eventId',
    { preHandler: app.authenticate },
    async (request) => {
      alerts.deleteEvent(request.params.eventId);
      return { ok: true };
    },
  );

  app.get('/api/alerts/rules', { preHandler: app.authenticate }, async () => ({ rules: alerts.listRules() }));

  app.post('/api/alerts/rules', { preHandler: app.authenticate }, async (request) => {
    const input = parseWith(AlertRuleInputSchema, request.body ?? {}, '告警规则参数无效');
    return { rule: alerts.createRule(input) };
  });

  app.put<{ Params: { ruleId: string } }>(
    '/api/alerts/rules/:ruleId',
    { preHandler: app.authenticate },
    async (request) => {
      const input = parseWith(AlertRuleInputSchema, request.body ?? {}, '告警规则参数无效');
      return { rule: alerts.updateRule(request.params.ruleId, input) };
    },
  );

  app.delete<{ Params: { ruleId: string } }>(
    '/api/alerts/rules/:ruleId',
    { preHandler: app.authenticate },
    async (request) => {
      alerts.deleteRule(request.params.ruleId);
      return { ok: true };
    },
  );

  app.get('/api/alerts/channels', { preHandler: app.authenticate }, async () => ({ channels: alerts.listChannels() }));

  app.post('/api/alerts/channels', { preHandler: app.authenticate }, async (request) => {
    const input = parseWith(AlertChannelInputSchema, request.body ?? {}, '通知渠道参数无效');
    return { channel: alerts.createChannel(input) };
  });

  app.put<{ Params: { channelId: string } }>(
    '/api/alerts/channels/:channelId',
    { preHandler: app.authenticate },
    async (request) => {
      const input = parseWith(AlertChannelInputSchema, request.body ?? {}, '通知渠道参数无效');
      return { channel: alerts.updateChannel(request.params.channelId, input) };
    },
  );

  app.delete<{ Params: { channelId: string } }>(
    '/api/alerts/channels/:channelId',
    { preHandler: app.authenticate },
    async (request) => {
      alerts.deleteChannel(request.params.channelId);
      return { ok: true };
    },
  );

  app.post<{ Params: { channelId: string } }>(
    '/api/alerts/channels/:channelId/test',
    { preHandler: app.authenticate },
    async (request) => alerts.testChannel(request.params.channelId),
  );

  app.get('/api/alerts/silences', { preHandler: app.authenticate }, async () => ({ silences: alerts.listSilences() }));

  app.post('/api/alerts/silences', { preHandler: app.authenticate }, async (request) => {
    const input = parseWith(AlertSilenceInputSchema, request.body ?? {}, '静默窗口参数无效');
    return { silence: alerts.createSilence(input) };
  });

  app.delete<{ Params: { silenceId: string } }>(
    '/api/alerts/silences/:silenceId',
    { preHandler: app.authenticate },
    async (request) => {
      alerts.deleteSilence(request.params.silenceId);
      return { ok: true };
    },
  );
}
