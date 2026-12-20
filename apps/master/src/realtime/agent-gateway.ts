import type { FastifyBaseLogger } from 'fastify';
import type { Namespace, Socket } from 'socket.io';
import {
  AGENT_EVENTS,
  AgentAuthSchema,
  HeartbeatSchema,
  LogStreamCloseSchema,
  LogStreamDataSchema,
  LogStreamEndSchema,
  LogStreamErrorSchema,
  LogStreamOpenAckSchema,
  LogStreamOpenToAgentSchema,
  PtyCloseSchema,
  PtyDataSchema,
  PtyErrorSchema,
  PtyExitSchema,
  PtyInputSchema,
  PtyOpenAckSchema,
  PtyOpenToAgentSchema,
  PtyResizeSchema,
  RegisterAckSchema,
  RegisterPayloadSchema,
  RpcResponseSchema,
  TaskProgressSchema,
  TelemetryMetricsSchema,
  type Heartbeat,
  type LogStreamOpenAck,
  type PtyOpenAck,
  type RegisterAck,
  type SystemInfo,
} from '@xekipanel/protocol';
import { AppError, isAppError } from '../errors.js';
import type { NodeService } from '../services/node-service.js';
import type { TelemetryService } from '../services/telemetry-service.js';
import type { RealtimeBus } from './bus.js';

interface AgentSocketData {
  pendingTokenId?: string;
  nodeId?: string;
  handlersInstalled?: boolean;
}

type AgentSocket = Socket<any, any, any, AgentSocketData>;
type Ack = (...args: any[]) => void;

function safeAck(ack: unknown): Ack {
  return typeof ack === 'function' ? (ack as Ack) : () => undefined;
}

function toRegisterError(error: unknown): Extract<RegisterAck, { ok: false }> {
  if (isAppError(error)) {
    return { ok: false, error: { code: error.code, message: error.message } };
  }
  return { ok: false, error: { code: 'registration_failed', message: '节点注册失败' } };
}

export class AgentGateway {
  private readonly sockets = new Map<string, AgentSocket>();

  constructor(
    private readonly nsp: Namespace,
    private readonly nodes: NodeService,
    private readonly telemetry: TelemetryService,
    private readonly bus: RealtimeBus,
    private readonly logger: FastifyBaseLogger,
  ) {}

  register(): void {
    this.nsp.use((rawSocket, next) => {
      const socket = rawSocket as unknown as AgentSocket;
      const parsed = AgentAuthSchema.safeParse(socket.handshake.auth ?? {});
      if (!parsed.success) {
        next(new Error('invalid_auth_payload'));
        return;
      }
      if ('registrationToken' in parsed.data) {
        const token = this.nodes.validateRegistrationToken(parsed.data.registrationToken);
        if (!token) {
          next(new Error('invalid_registration_token'));
          return;
        }
        socket.data.pendingTokenId = token.id;
      } else {
        const node = this.nodes.authenticateAgent(parsed.data.nodeId, parsed.data.secret);
        if (!node) {
          next(new Error('invalid_node_credentials'));
          return;
        }
        socket.data.nodeId = node.id;
      }
      next();
    });

    this.nsp.on('connection', (rawSocket) => {
      const socket = rawSocket as unknown as AgentSocket;
      const nodeId = socket.data.nodeId;
      if (nodeId) {
        this.installHandlers(socket);
        const existing = this.sockets.get(nodeId);
        if (existing && existing.id !== socket.id) {
          this.terminateSocket(nodeId, 'session_superseded');
        }
        this.activate(socket, nodeId, null, null);
        return;
      }
      this.handleRegistration(socket);
    });
  }

  isOnline(nodeId: string): boolean {
    return this.sockets.get(nodeId)?.connected === true;
  }

  onlineNodeIds(): string[] {
    return [...this.sockets.keys()];
  }

  async call(nodeId: string, method: string, params: unknown, timeoutMs: number): Promise<unknown> {
    const socket = this.sockets.get(nodeId);
    if (!socket?.connected) throw new AppError(503, 'node_offline', '节点离线');
    const raw = await new Promise<unknown>((resolve, reject) => {
      socket.timeout(timeoutMs).emit(AGENT_EVENTS.RPC_EXEC, { method, params }, (error: Error | null, response: unknown) => {
        if (error) {
          reject(new AppError(504, 'agent_timeout', '节点响应超时'));
          return;
        }
        resolve(response);
      });
    });
    const parsed = RpcResponseSchema.safeParse(raw);
    if (!parsed.success) throw new AppError(502, 'invalid_agent_response', '节点返回了无效响应');
    if (!parsed.data.ok) {
      const code = parsed.data.error.code;
      const status = code === 'invalid_params' ? 400 : code === 'not_found' ? 404 : code === 'permission_denied' ? 403 : 422;
      throw new AppError(status, code, parsed.data.error.message);
    }
    return parsed.data.data;
  }

  async openPty(
    nodeId: string,
    payload: { sessionId: string; cols: number; rows: number; containerId?: string },
  ): Promise<PtyOpenAck> {
    const socket = this.sockets.get(nodeId);
    if (!socket?.connected) {
      return { ok: false, error: { code: 'node_offline', message: '节点离线' } };
    }
    const parsedPayload = PtyOpenToAgentSchema.safeParse(payload);
    if (!parsedPayload.success) {
      return { ok: false, error: { code: 'invalid_params', message: '终端参数无效' } };
    }
    const raw = await new Promise<unknown>((resolve) => {
      socket.timeout(10_000).emit(AGENT_EVENTS.STREAM_PTY_OPEN, parsedPayload.data, (error: Error | null, response: unknown) => {
        if (error) {
          resolve({ ok: false, error: { code: 'agent_timeout', message: '终端启动超时' } });
          return;
        }
        resolve(response);
      });
    });
    const parsed = PtyOpenAckSchema.safeParse(raw);
    if (!parsed.success) {
      return { ok: false, error: { code: 'invalid_agent_response', message: '节点返回了无效响应' } };
    }
    return parsed.data;
  }

  sendPtyInput(nodeId: string, payload: unknown): void {
    const parsed = PtyInputSchema.safeParse(payload);
    if (!parsed.success) return;
    this.sockets.get(nodeId)?.emit(AGENT_EVENTS.STREAM_PTY_INPUT, parsed.data);
  }

  sendPtyResize(nodeId: string, payload: unknown): void {
    const parsed = PtyResizeSchema.safeParse(payload);
    if (!parsed.success) return;
    this.sockets.get(nodeId)?.emit(AGENT_EVENTS.STREAM_PTY_RESIZE, parsed.data);
  }

  sendPtyClose(nodeId: string, payload: unknown): void {
    const parsed = PtyCloseSchema.safeParse(payload);
    if (!parsed.success) return;
    this.sockets.get(nodeId)?.emit(AGENT_EVENTS.STREAM_PTY_CLOSE, parsed.data);
  }

  async openLogStream(
    nodeId: string,
    payload: { streamId: string; source: 'container'; target: string; tail: number },
  ): Promise<LogStreamOpenAck> {
    const socket = this.sockets.get(nodeId);
    if (!socket?.connected) {
      return { ok: false, error: { code: 'node_offline', message: '节点离线' } };
    }
    const parsedPayload = LogStreamOpenToAgentSchema.safeParse(payload);
    if (!parsedPayload.success) {
      return { ok: false, error: { code: 'invalid_params', message: '日志流参数无效' } };
    }
    const raw = await new Promise<unknown>((resolve) => {
      socket.timeout(10_000).emit(AGENT_EVENTS.STREAM_LOGS_OPEN, parsedPayload.data, (error: Error | null, response: unknown) => {
        if (error) {
          resolve({ ok: false, error: { code: 'agent_timeout', message: '日志流启动超时' } });
          return;
        }
        resolve(response);
      });
    });
    const parsed = LogStreamOpenAckSchema.safeParse(raw);
    if (!parsed.success) {
      return { ok: false, error: { code: 'invalid_agent_response', message: '节点返回了无效响应' } };
    }
    return parsed.data;
  }

  sendLogsClose(nodeId: string, payload: unknown): void {
    const parsed = LogStreamCloseSchema.safeParse(payload);
    if (!parsed.success) return;
    this.sockets.get(nodeId)?.emit(AGENT_EVENTS.STREAM_LOGS_CLOSE, parsed.data);
  }

  disconnectNode(nodeId: string, reason = 'removed'): void {
    this.terminateSocket(nodeId, reason);
  }

  private terminateSocket(nodeId: string, reason: string): void {
    const socket = this.sockets.get(nodeId);
    if (!socket) return;
    this.sockets.delete(nodeId);
    socket.disconnect(true);
    this.handleDisconnect(socket, { notify: false, reason });
  }

  private handleRegistration(socket: AgentSocket): void {
    socket.on(AGENT_EVENTS.REGISTER, (payload: unknown, rawAck: unknown) => {
      const ack = safeAck(rawAck);
      const tokenId = socket.data.pendingTokenId;
      if (!tokenId) {
        ack({ ok: false, error: { code: 'invalid_state', message: '缺少注册令牌' } } satisfies RegisterAck);
        return;
      }
      const parsed = RegisterPayloadSchema.safeParse(payload);
      if (!parsed.success) {
        ack({ ok: false, error: { code: 'invalid_payload', message: '注册信息无效' } } satisfies RegisterAck);
        socket.disconnect(true);
        return;
      }
      try {
        const registered = this.nodes.registerWithToken(tokenId, parsed.data);
        delete socket.data.pendingTokenId;
        socket.data.nodeId = registered.node.id;
        this.installHandlers(socket);
        const existing = this.sockets.get(registered.node.id);
        if (existing && existing.id !== socket.id) this.terminateSocket(registered.node.id, 'session_superseded');
        const node = this.activate(
          socket,
          registered.node.id,
          parsed.data.agentVersion,
          parsed.data.systemInfo,
        );
        const response: RegisterAck = RegisterAckSchema.parse({
          ok: true,
          nodeId: registered.node.id,
          secret: registered.secret,
          node,
        });
        ack(response);
      } catch (error) {
        this.logger.warn({ err: error }, 'agent registration failed');
        ack(toRegisterError(error));
        socket.disconnect(true);
      }
    });
  }

  private installHandlers(socket: AgentSocket): void {
    if (socket.data.handlersInstalled) return;
    socket.data.handlersInstalled = true;
    const nodeId = socket.data.nodeId!;

    socket.on(AGENT_EVENTS.TELEMETRY_PUSH, (payload: unknown) => {
      if (socket.data.nodeId !== nodeId) return;
      const parsed = TelemetryMetricsSchema.safeParse(payload);
      if (!parsed.success) {
        this.logger.warn({ nodeId, issues: parsed.error.issues.slice(0, 3) }, 'rejected invalid telemetry payload');
        return;
      }
      this.telemetry.ingest(nodeId, parsed.data);
    });

    socket.on(AGENT_EVENTS.HEARTBEAT, (payload: unknown, rawAck: unknown) => {
      const ack = safeAck(rawAck);
      const parsed = HeartbeatSchema.safeParse(payload ?? {});
      if (!parsed.success) {
        ack({ ok: false, error: { code: 'invalid_payload', message: '心跳数据无效' } });
        return;
      }
      const heartbeat: Heartbeat = parsed.data;
      const node = this.nodes.heartbeat(nodeId, heartbeat);
      if (node) this.bus.emit('node:updated', node);
      ack({ ok: true, ts: Date.now() });
    });

    socket.on(AGENT_EVENTS.TASK_PROGRESS, (payload: unknown) => {
      const parsed = TaskProgressSchema.safeParse(payload);
      if (!parsed.success) return;
      this.bus.emit('task:progress', parsed.data);
    });

    socket.on(AGENT_EVENTS.STREAM_PTY_DATA, (payload: unknown) => {
      const parsed = PtyDataSchema.safeParse(payload);
      if (!parsed.success) return;
      this.bus.emit('pty:data', { nodeId, sessionId: parsed.data.sessionId, data: parsed.data.data });
    });

    socket.on(AGENT_EVENTS.STREAM_PTY_EXIT, (payload: unknown) => {
      const parsed = PtyExitSchema.safeParse(payload);
      if (!parsed.success) return;
      this.bus.emit('pty:exit', {
        nodeId,
        sessionId: parsed.data.sessionId,
        exitCode: parsed.data.exitCode,
        signal: parsed.data.signal,
      });
    });

    socket.on(AGENT_EVENTS.STREAM_PTY_ERROR, (payload: unknown) => {
      const parsed = PtyErrorSchema.safeParse(payload);
      if (!parsed.success) return;
      this.bus.emit('pty:error', {
        nodeId,
        sessionId: parsed.data.sessionId,
        code: parsed.data.code,
        message: parsed.data.message,
      });
    });

    socket.on(AGENT_EVENTS.STREAM_LOGS_DATA, (payload: unknown) => {
      const parsed = LogStreamDataSchema.safeParse(payload);
      if (!parsed.success) return;
      this.bus.emit('logs:data', {
        nodeId,
        streamId: parsed.data.streamId,
        stream: parsed.data.stream,
        data: parsed.data.data,
      });
    });

    socket.on(AGENT_EVENTS.STREAM_LOGS_END, (payload: unknown) => {
      const parsed = LogStreamEndSchema.safeParse(payload);
      if (!parsed.success) return;
      this.bus.emit('logs:end', { nodeId, streamId: parsed.data.streamId, reason: parsed.data.reason });
    });

    socket.on(AGENT_EVENTS.STREAM_LOGS_ERROR, (payload: unknown) => {
      const parsed = LogStreamErrorSchema.safeParse(payload);
      if (!parsed.success) return;
      this.bus.emit('logs:error', {
        nodeId,
        streamId: parsed.data.streamId,
        code: parsed.data.code,
        message: parsed.data.message,
      });
    });

    socket.on('disconnect', () => {
      this.handleDisconnect(socket, { notify: true });
    });
  }

  private activate(
    socket: AgentSocket,
    nodeId: string,
    agentVersion: string | null,
    info: SystemInfo | null,
  ) {
    this.sockets.set(nodeId, socket);
    const now = Date.now();
    const node = this.nodes.markOnline(nodeId, now, agentVersion, info);
    this.bus.emit('node:status', { nodeId, status: 'online', at: now, node });
    return node;
  }

  private handleDisconnect(socket: AgentSocket, options: { notify: boolean; reason?: string }): void {
    const nodeId = socket.data.nodeId;
    if (!nodeId) return;
    if (!options.notify) {
      if (this.sockets.get(nodeId) === socket) this.sockets.delete(nodeId);
      return;
    }
    // A stale socket that was already replaced must never mark the replacement offline.
    if (this.sockets.get(nodeId) !== socket) return;
    this.sockets.delete(nodeId);
    const now = Date.now();
    const node = this.nodes.markOffline(nodeId, now);
    this.bus.emit('node:status', { nodeId, status: 'offline', at: now, node: node ?? undefined });
    this.bus.emit('agent:disconnected', { nodeId });
  }
}
