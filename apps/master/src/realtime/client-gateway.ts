import type { FastifyBaseLogger } from 'fastify';
import type { Namespace, Socket } from 'socket.io';
import {
  CLIENT_EVENTS,
  ClientAuthSchema,
  LogStreamCloseSchema,
  LogStreamStartSchema,
  PtyCloseSchema,
  PtyInputSchema,
  PtyOpenFromClientSchema,
  PtyResizeSchema,
  type NodeSnapshot,
  type PtyOpenAck,
  type UserRole,
  type UserView,
} from '@xekipanel/protocol';
import type { NodeService } from '../services/node-service.js';
import type { TelemetryService } from '../services/telemetry-service.js';
import type { AgentGateway } from './agent-gateway.js';
import type { RealtimeBus } from './bus.js';

export interface JwtUserPayload {
  sub: string;
  username: string;
  role: UserRole;
  // Download tickets are signed with the same secret but are only accepted by the download endpoint.
  typ?: 'download';
  nodeId?: string;
  path?: string;
  purpose?: 'db-backup';
  databaseId?: string;
  backupName?: string;
}

interface ClientSocketData {
  user: UserView;
  ptySessions: Set<string>;
  logStreams: Set<string>;
}

type ClientSocket = Socket<any, any, any, ClientSocketData>;
type Ack = (...args: any[]) => void;

interface PtySession {
  sessionId: string;
  nodeId: string;
  clientSocket: ClientSocket;
}

interface LogSession {
  streamId: string;
  nodeId: string;
  clientSocket: ClientSocket;
}

function safeAck(ack: unknown): Ack {
  return typeof ack === 'function' ? (ack as Ack) : () => undefined;
}

export class ClientGateway {
  private readonly sessions = new Map<string, PtySession>();
  private readonly logSessions = new Map<string, LogSession>();

  constructor(
    private readonly nsp: Namespace,
    private readonly agentGateway: AgentGateway,
    private readonly nodes: NodeService,
    private readonly telemetry: TelemetryService,
    private readonly bus: RealtimeBus,
    private readonly verifyToken: (token: string) => JwtUserPayload,
    private readonly findUser: (id: string) => UserView | null,
    private readonly logger: FastifyBaseLogger,
  ) {}

  register(): void {
    this.nsp.use((rawSocket, next) => {
      try {
        const socket = rawSocket as unknown as ClientSocket;
        const auth = ClientAuthSchema.safeParse(socket.handshake.auth ?? {});
        if (!auth.success) {
          next(new Error('unauthorized'));
          return;
        }
        const payload = this.verifyToken(auth.data.token);
        if (payload.typ === 'download') {
          next(new Error('unauthorized'));
          return;
        }
        const user = this.findUser(payload.sub);
        if (!user) {
          next(new Error('unauthorized'));
          return;
        }
        socket.data.user = user;
        socket.data.ptySessions = new Set<string>();
        socket.data.logStreams = new Set<string>();
        next();
      } catch {
        next(new Error('unauthorized'));
      }
    });

    this.nsp.on('connection', (rawSocket) => {
      const socket = rawSocket as unknown as ClientSocket;
      socket.join('clients');
      const snapshot: NodeSnapshot = {
        nodes: this.nodes.listNodes(),
        latest: this.telemetry.latestRecord(),
        serverTime: Date.now(),
      };
      socket.emit(CLIENT_EVENTS.NODES_SNAPSHOT, snapshot);

      socket.on(CLIENT_EVENTS.STREAM_PTY_OPEN, async (payload: unknown, rawAck: unknown) => {
        const ack = safeAck(rawAck);
        const parsed = PtyOpenFromClientSchema.safeParse(payload);
        if (!parsed.success) {
          ack({ ok: false, error: { code: 'invalid_params', message: '终端参数无效' } } satisfies PtyOpenAck);
          return;
        }
        const input = parsed.data;
        if (socket.data.user.role === 'viewer') {
          ack({ ok: false, error: { code: 'permission_denied', message: '只读账户不能使用终端' } } satisfies PtyOpenAck);
          return;
        }
        if (this.sessions.has(input.sessionId)) {
          ack({ ok: false, error: { code: 'session_exists', message: '终端会话已存在' } } satisfies PtyOpenAck);
          return;
        }
        try {
          this.nodes.getNode(input.nodeId);
        } catch {
          ack({ ok: false, error: { code: 'node_not_found', message: '节点不存在' } } satisfies PtyOpenAck);
          return;
        }
        // Register the session before the agent round-trip: the PTY can emit its first prompt
        // before the open acknowledgement reaches the browser, and those bytes must not be dropped.
        const session: PtySession = {
          sessionId: input.sessionId,
          nodeId: input.nodeId,
          clientSocket: socket,
        };
        this.sessions.set(input.sessionId, session);
        socket.data.ptySessions.add(input.sessionId);

        const result = await this.agentGateway.openPty(input.nodeId, {
          sessionId: input.sessionId,
          cols: input.cols,
          rows: input.rows,
          ...(input.containerId ? { containerId: input.containerId } : {}),
        });
        if (!result.ok) {
          if (this.sessions.get(input.sessionId) === session) this.removeSession(input.sessionId, false);
          ack(result);
          return;
        }
        if (this.sessions.get(input.sessionId) !== session) {
          this.agentGateway.sendPtyClose(input.nodeId, { sessionId: input.sessionId });
          ack({ ok: false, error: { code: 'session_closed', message: '终端会话已关闭' } } satisfies PtyOpenAck);
          return;
        }
        ack({ ok: true } satisfies PtyOpenAck);
      });

      socket.on(CLIENT_EVENTS.STREAM_PTY_INPUT, (payload: unknown) => {
        const parsed = PtyInputSchema.safeParse(payload);
        if (!parsed.success) return;
        const session = this.ownedSession(socket, parsed.data.sessionId);
        if (!session) return;
        this.agentGateway.sendPtyInput(session.nodeId, parsed.data);
      });

      socket.on(CLIENT_EVENTS.STREAM_PTY_RESIZE, (payload: unknown) => {
        const parsed = PtyResizeSchema.safeParse(payload);
        if (!parsed.success) return;
        const session = this.ownedSession(socket, parsed.data.sessionId);
        if (!session) return;
        this.agentGateway.sendPtyResize(session.nodeId, parsed.data);
      });

      socket.on(CLIENT_EVENTS.STREAM_PTY_CLOSE, (payload: unknown) => {
        const parsed = PtyCloseSchema.safeParse(payload);
        if (!parsed.success) return;
        const session = this.ownedSession(socket, parsed.data.sessionId);
        if (!session) return;
        this.removeSession(session.sessionId, true);
      });

      socket.on(CLIENT_EVENTS.STREAM_LOGS_START, async (payload: unknown, rawAck: unknown) => {
        const ack = safeAck(rawAck);
        const parsed = LogStreamStartSchema.safeParse(payload);
        if (!parsed.success) {
          ack({ ok: false, error: { code: 'invalid_params', message: '日志参数无效' } });
          return;
        }
        const input = parsed.data;
        if (socket.data.user.role === 'viewer') {
          ack({ ok: false, error: { code: 'permission_denied', message: '只读账户不能查看实时日志' } });
          return;
        }
        if (this.logSessions.has(input.streamId)) {
          ack({ ok: false, error: { code: 'session_exists', message: '日志流已存在' } });
          return;
        }
        try {
          this.nodes.getNode(input.nodeId);
        } catch {
          ack({ ok: false, error: { code: 'node_not_found', message: '节点不存在' } });
          return;
        }
        const session: LogSession = { streamId: input.streamId, nodeId: input.nodeId, clientSocket: socket };
        this.logSessions.set(input.streamId, session);
        socket.data.logStreams.add(input.streamId);
        const result = await this.agentGateway.openLogStream(input.nodeId, {
          streamId: input.streamId,
          source: input.source,
          target: input.target,
          tail: input.tail,
        });
        if (!result.ok) {
          if (this.logSessions.get(input.streamId) === session) this.removeLogSession(input.streamId, false);
          ack(result);
          return;
        }
        if (this.logSessions.get(input.streamId) !== session) {
          this.agentGateway.sendLogsClose(input.nodeId, { streamId: input.streamId });
          ack({ ok: false, error: { code: 'session_closed', message: '日志流已关闭' } });
          return;
        }
        ack({ ok: true });
      });

      socket.on(CLIENT_EVENTS.STREAM_LOGS_CLOSE, (payload: unknown) => {
        const parsed = LogStreamCloseSchema.safeParse(payload);
        if (!parsed.success) return;
        const session = this.ownedLogSession(socket, parsed.data.streamId);
        if (!session) return;
        this.removeLogSession(session.streamId, true);
      });

      socket.on('disconnect', () => {
        for (const sessionId of [...socket.data.ptySessions]) {
          if (this.sessions.get(sessionId)?.clientSocket.id === socket.id) {
            this.removeSession(sessionId, true);
          }
        }
        socket.data.ptySessions.clear();
        for (const streamId of [...socket.data.logStreams]) {
          if (this.logSessions.get(streamId)?.clientSocket.id === socket.id) {
            this.removeLogSession(streamId, true);
          }
        }
        socket.data.logStreams.clear();
      });
    });

    this.bus.on('telemetry', (update) => {
      this.nsp.to('clients').emit(CLIENT_EVENTS.TELEMETRY_UPDATE, update);
    });
    this.bus.on('node:status', (event) => {
      this.nsp.to('clients').emit(CLIENT_EVENTS.NODE_STATUS, event);
    });
    this.bus.on('node:updated', (node) => {
      this.nsp.to('clients').emit(CLIENT_EVENTS.NODE_UPDATED, node);
    });
    this.bus.on('node:removed', (event) => {
      this.nsp.to('clients').emit(CLIENT_EVENTS.NODE_REMOVED, event);
    });
    this.bus.on('task:progress', (progress) => {
      this.nsp.to('clients').emit(CLIENT_EVENTS.TASK_PROGRESS, progress);
    });
    this.bus.on('pty:data', (event) => {
      const session = this.matchSession(event.nodeId, event.sessionId);
      if (!session) return;
      session.clientSocket.emit(CLIENT_EVENTS.STREAM_PTY_DATA, {
        sessionId: event.sessionId,
        data: event.data,
      });
    });
    this.bus.on('pty:exit', (event) => {
      const session = this.matchSession(event.nodeId, event.sessionId);
      if (!session) return;
      this.removeSession(session.sessionId, false);
      session.clientSocket.emit(CLIENT_EVENTS.STREAM_PTY_EXIT, {
        sessionId: event.sessionId,
        exitCode: event.exitCode,
        signal: event.signal,
      });
    });
    this.bus.on('pty:error', (event) => {
      const session = this.matchSession(event.nodeId, event.sessionId);
      if (!session) return;
      session.clientSocket.emit(CLIENT_EVENTS.STREAM_PTY_ERROR, {
        sessionId: event.sessionId,
        code: event.code,
        message: event.message,
      });
    });
    this.bus.on('logs:data', (event) => {
      const session = this.matchLogSession(event.nodeId, event.streamId);
      if (!session) return;
      session.clientSocket.emit(CLIENT_EVENTS.STREAM_LOGS_DATA, {
        streamId: event.streamId,
        stream: event.stream,
        data: event.data,
      });
    });
    this.bus.on('logs:end', (event) => {
      const session = this.matchLogSession(event.nodeId, event.streamId);
      if (!session) return;
      this.removeLogSession(session.streamId, false);
      session.clientSocket.emit(CLIENT_EVENTS.STREAM_LOGS_END, { streamId: event.streamId, reason: event.reason });
    });
    this.bus.on('logs:error', (event) => {
      const session = this.matchLogSession(event.nodeId, event.streamId);
      if (!session) return;
      session.clientSocket.emit(CLIENT_EVENTS.STREAM_LOGS_ERROR, {
        streamId: event.streamId,
        code: event.code,
        message: event.message,
      });
    });
    this.bus.on('agent:disconnected', ({ nodeId }) => {
      for (const session of [...this.sessions.values()]) {
        if (session.nodeId !== nodeId) continue;
        this.removeSession(session.sessionId, false);
        session.clientSocket.emit(CLIENT_EVENTS.STREAM_PTY_EXIT, {
          sessionId: session.sessionId,
          exitCode: -1,
          signal: 'agent_disconnected',
        });
      }
      for (const session of [...this.logSessions.values()]) {
        if (session.nodeId !== nodeId) continue;
        this.removeLogSession(session.streamId, false);
        session.clientSocket.emit(CLIENT_EVENTS.STREAM_LOGS_ERROR, {
          streamId: session.streamId,
          code: 'agent_disconnected',
          message: '节点已断开',
        });
        session.clientSocket.emit(CLIENT_EVENTS.STREAM_LOGS_END, {
          streamId: session.streamId,
          reason: 'agent_disconnected',
        });
      }
    });
  }

  private ownedLogSession(socket: ClientSocket, streamId: string): LogSession | null {
    const session = this.logSessions.get(streamId);
    return session && session.clientSocket.id === socket.id ? session : null;
  }

  private matchLogSession(nodeId: string, streamId: string): LogSession | null {
    const session = this.logSessions.get(streamId);
    return session && session.nodeId === nodeId ? session : null;
  }

  private removeLogSession(streamId: string, notifyAgent: boolean): void {
    const session = this.logSessions.get(streamId);
    if (!session) return;
    this.logSessions.delete(streamId);
    session.clientSocket.data.logStreams.delete(streamId);
    if (notifyAgent) this.agentGateway.sendLogsClose(session.nodeId, { streamId });
  }

  private ownedSession(socket: ClientSocket, sessionId: string): PtySession | null {
    const session = this.sessions.get(sessionId);
    return session && session.clientSocket.id === socket.id ? session : null;
  }

  private matchSession(nodeId: string, sessionId: string): PtySession | null {
    const session = this.sessions.get(sessionId);
    return session && session.nodeId === nodeId ? session : null;
  }

  private removeSession(sessionId: string, notifyAgent: boolean): void {
    const session = this.sessions.get(sessionId);
    if (!session) return;
    this.sessions.delete(sessionId);
    session.clientSocket.data.ptySessions.delete(sessionId);
    if (notifyAgent) this.agentGateway.sendPtyClose(session.nodeId, { sessionId });
  }
}
