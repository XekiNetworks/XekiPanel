import {
  CLIENT_EVENTS,
  NodeSnapshotSchema,
  NodeStatusEventSchema,
  NodeViewSchema,
  PtyOpenAckSchema,
  TelemetryUpdateSchema,
  type NodeSnapshot,
  type NodeStatusEvent,
  type NodeView,
  type PtyOpenAck,
  type TelemetryUpdate,
} from '@xekipanel/protocol';
import { defineStore } from 'pinia';
import { computed, reactive, ref, shallowRef } from 'vue';
import { io, type Socket } from 'socket.io-client';
import { api } from '@/api';
import { getStoredToken, notifyUnauthorized } from '@/api/http';

const REALTIME_OFFLINE: PtyOpenAck = {
  ok: false,
  error: { code: 'realtime_offline', message: '实时连接已断开' },
};

export const useNodesStore = defineStore('nodes', () => {
  const nodes = ref<NodeView[]>([]);
  const latest = reactive<Record<string, TelemetryUpdate>>({});
  const socket = shallowRef<Socket | null>(null);
  const loaded = ref(false);
  const loading = ref(false);
  const realtimeConnected = ref(false);

  const onlineCount = computed(() => nodes.value.filter((node) => node.status === 'online').length);
  const groups = computed(() =>
    [...new Set(nodes.value.map((node) => node.group).filter((group) => group.length > 0))].sort((a, b) =>
      a.localeCompare(b, 'zh-CN'),
    ),
  );
  const regions = computed(() =>
    [...new Set(nodes.value.map((node) => node.region).filter((region) => region.length > 0))].sort((a, b) =>
      a.localeCompare(b, 'zh-CN'),
    ),
  );

  function nodeById(nodeId: string): NodeView | undefined {
    return nodes.value.find((node) => node.id === nodeId);
  }

  function upsertNode(next: NodeView) {
    const index = nodes.value.findIndex((node) => node.id === next.id);
    if (index >= 0) nodes.value[index] = next;
    else nodes.value.push(next);
  }

  function applySnapshot(snapshot: NodeSnapshot) {
    nodes.value = snapshot.nodes;
    for (const key of Object.keys(latest)) delete latest[key];
    for (const [nodeId, update] of Object.entries(snapshot.latest)) latest[nodeId] = update;
    loaded.value = true;
  }

  function applyTelemetry(update: TelemetryUpdate) {
    latest[update.nodeId] = update;
  }

  function handleStatus(event: NodeStatusEvent) {
    const index = nodes.value.findIndex((node) => node.id === event.nodeId);
    if (event.node) {
      if (index >= 0) nodes.value[index] = event.node;
      else nodes.value.push(event.node);
      return;
    }
    if (index >= 0) nodes.value[index] = { ...nodes.value[index]!, status: event.status };
  }

  async function fetchNodes() {
    loading.value = true;
    try {
      const result = await api.listNodes();
      nodes.value = result.nodes;
      loaded.value = true;
    } finally {
      loading.value = false;
    }
  }

  function connectRealtime(): Socket | null {
    if (socket.value) return socket.value;
    const token = getStoredToken();
    if (!token) return null;
    const nextSocket = io('/client', {
      auth: { token },
      transports: ['websocket', 'polling'],
      reconnection: true,
      reconnectionAttempts: Infinity,
      reconnectionDelay: 1000,
      reconnectionDelayMax: 10_000,
      randomizationFactor: 0.5,
      timeout: 10_000,
    });

    nextSocket.on('connect', () => {
      realtimeConnected.value = true;
    });
    nextSocket.on('disconnect', () => {
      realtimeConnected.value = false;
    });
    nextSocket.on('connect_error', (error: Error) => {
      realtimeConnected.value = false;
      if (error.message === 'unauthorized') notifyUnauthorized();
    });
    nextSocket.on(CLIENT_EVENTS.NODES_SNAPSHOT, (payload: unknown) => {
      const parsed = NodeSnapshotSchema.safeParse(payload);
      if (parsed.success) applySnapshot(parsed.data);
    });
    nextSocket.on(CLIENT_EVENTS.NODE_STATUS, (payload: unknown) => {
      const parsed = NodeStatusEventSchema.safeParse(payload);
      if (parsed.success) handleStatus(parsed.data);
    });
    nextSocket.on(CLIENT_EVENTS.NODE_UPDATED, (payload: unknown) => {
      const parsed = NodeViewSchema.safeParse(payload);
      if (parsed.success) upsertNode(parsed.data);
    });
    nextSocket.on(CLIENT_EVENTS.NODE_REMOVED, (payload: unknown) => {
      const nodeId = (payload as { nodeId?: unknown } | null)?.nodeId;
      if (typeof nodeId !== 'string') return;
      nodes.value = nodes.value.filter((node) => node.id !== nodeId);
      delete latest[nodeId];
    });
    nextSocket.on(CLIENT_EVENTS.TELEMETRY_UPDATE, (payload: unknown) => {
      const parsed = TelemetryUpdateSchema.safeParse(payload);
      if (parsed.success) applyTelemetry(parsed.data);
    });

    socket.value = nextSocket;
    return nextSocket;
  }

  async function init() {
    connectRealtime();
    if (!loaded.value) {
      try {
        await fetchNodes();
      } catch {
        // Realtime snapshot or a later reconnect will populate the view.
      }
    }
  }

  function disconnectRealtime() {
    if (socket.value) {
      socket.value.removeAllListeners();
      socket.value.disconnect();
    }
    socket.value = null;
    realtimeConnected.value = false;
  }

  function reset() {
    disconnectRealtime();
    nodes.value = [];
    for (const key of Object.keys(latest)) delete latest[key];
    loaded.value = false;
  }

  function openPty(payload: {
    sessionId: string;
    nodeId: string;
    cols: number;
    rows: number;
    containerId?: string;
  }): Promise<PtyOpenAck> {
    const active = socket.value;
    if (!active?.connected) return Promise.resolve(REALTIME_OFFLINE);
    return new Promise((resolve) => {
      let settled = false;
      const timer = window.setTimeout(() => {
        if (settled) return;
        settled = true;
        resolve({ ok: false, error: { code: 'pty_timeout', message: '终端连接超时' } });
      }, 12_000);
      active.emit(CLIENT_EVENTS.STREAM_PTY_OPEN, payload, (ack: unknown) => {
        if (settled) return;
        settled = true;
        window.clearTimeout(timer);
        const parsed = PtyOpenAckSchema.safeParse(ack);
        resolve(parsed.success ? parsed.data : { ok: false, error: { code: 'invalid_ack', message: '节点返回异常' } });
      });
    });
  }

  return {
    nodes,
    latest,
    socket,
    loaded,
    loading,
    realtimeConnected,
    onlineCount,
    groups,
    regions,
    nodeById,
    applyTelemetry,
    fetchNodes,
    connectRealtime,
    init,
    disconnectRealtime,
    reset,
    openPty,
  };
});
