import type { NodeStatusEvent, NodeView, TaskProgress, TelemetryUpdate } from '@xekipanel/protocol';

export interface PtyDataEvent {
  nodeId: string;
  sessionId: string;
  data: string;
}

export interface PtyExitEvent {
  nodeId: string;
  sessionId: string;
  exitCode: number;
  signal?: string;
}

export interface PtyErrorEvent {
  nodeId: string;
  sessionId: string;
  code: string;
  message: string;
}

export interface LogDataEvent {
  nodeId: string;
  streamId: string;
  stream: 'stdout' | 'stderr';
  data: string;
}

export interface LogEndEvent {
  nodeId: string;
  streamId: string;
  reason: string;
}

export interface LogErrorEvent {
  nodeId: string;
  streamId: string;
  code: string;
  message: string;
}

export interface RealtimeEvents {
  telemetry: TelemetryUpdate;
  'node:status': NodeStatusEvent;
  'node:updated': NodeView;
  'node:removed': { nodeId: string };
  'task:progress': TaskProgress;
  'pty:data': PtyDataEvent;
  'pty:exit': PtyExitEvent;
  'pty:error': PtyErrorEvent;
  'logs:data': LogDataEvent;
  'logs:end': LogEndEvent;
  'logs:error': LogErrorEvent;
  'agent:disconnected': { nodeId: string };
}

type Handler<T> = (payload: T) => void;

export class RealtimeBus {
  private readonly handlers = new Map<keyof RealtimeEvents, Set<Handler<never>>>();

  on<K extends keyof RealtimeEvents>(event: K, handler: Handler<RealtimeEvents[K]>): () => void {
    let set = this.handlers.get(event);
    if (!set) {
      set = new Set();
      this.handlers.set(event, set);
    }
    set.add(handler as Handler<never>);
    return () => set?.delete(handler as Handler<never>);
  }

  emit<K extends keyof RealtimeEvents>(event: K, payload: RealtimeEvents[K]): void {
    const set = this.handlers.get(event);
    if (!set) return;
    for (const handler of set) {
      (handler as Handler<RealtimeEvents[K]>)(payload);
    }
  }
}
