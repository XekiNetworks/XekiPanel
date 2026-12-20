<script setup lang="ts">
import { CLIENT_EVENTS, type LogStreamData, type LogStreamEnd, type LogStreamError, type LogStreamOpenAck } from '@xekipanel/protocol';
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue';
import type { Socket } from 'socket.io-client';
import { useNodesStore } from '@/stores/nodes';

interface LogLine {
  key: number;
  stream: 'stdout' | 'stderr';
  text: string;
}

const props = defineProps<{
  open: boolean;
  nodeId: string;
  container: { id: string; name: string } | null;
}>();
const emit = defineEmits<{ 'update:open': [value: boolean] }>();

const nodesStore = useNodesStore();
const isOpen = computed({
  get: () => props.open,
  set: (value: boolean) => emit('update:open', value),
});

const MAX_LINES = 2000;
const tail = 300;

const lines = ref<LogLine[]>([]);
const status = ref<'idle' | 'connecting' | 'streaming' | 'ended' | 'error'>('idle');
const errorMessage = ref('');
const autoScroll = ref(true);
const logViewport = ref<HTMLDivElement | null>(null);

let boundSocket: Socket | null = null;
let activeStreamId = '';
let lineSeq = 0;
let partialBuffers: Record<'stdout' | 'stderr', string> = { stdout: '', stderr: '' };

function decodeBase64(value: string): string {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return new TextDecoder().decode(bytes);
}

function appendText(stream: 'stdout' | 'stderr', text: string) {
  if (!text) return;
  const combined = partialBuffers[stream] + text;
  const segments = combined.split('\n');
  const rest = segments.pop() ?? '';
  partialBuffers[stream] = rest.length > 16_000 ? '' : rest;
  if (rest.length > 16_000) segments.push(rest);
  if (segments.length === 0) return;
  const additions: LogLine[] = segments.map((segment) => ({
    key: ++lineSeq,
    stream,
    text: segment.endsWith('\r') ? segment.slice(0, -1) : segment,
  }));
  lines.value.push(...additions);
  if (lines.value.length > MAX_LINES) lines.value.splice(0, lines.value.length - MAX_LINES);
  if (autoScroll.value) {
    void nextTick(() => {
      const viewport = logViewport.value;
      if (viewport) viewport.scrollTop = viewport.scrollHeight;
    });
  }
}

function onData(message: LogStreamData) {
  if (message.streamId !== activeStreamId) return;
  if (status.value === 'connecting') status.value = 'streaming';
  appendText(message.stream, decodeBase64(message.data));
}

function onEnd(message: LogStreamEnd) {
  if (message.streamId !== activeStreamId) return;
  if (status.value !== 'error') status.value = 'ended';
  for (const stream of ['stdout', 'stderr'] as const) {
    if (partialBuffers[stream]) {
      appendText(stream, '\n');
    }
  }
}

function onError(message: LogStreamError) {
  if (message.streamId !== activeStreamId) return;
  status.value = 'error';
  errorMessage.value = message.message;
}

function detachSocket() {
  if (!boundSocket) return;
  boundSocket.off(CLIENT_EVENTS.STREAM_LOGS_DATA, onData);
  boundSocket.off(CLIENT_EVENTS.STREAM_LOGS_END, onEnd);
  boundSocket.off(CLIENT_EVENTS.STREAM_LOGS_ERROR, onError);
  boundSocket = null;
}

function stopStream() {
  const socket = boundSocket;
  const streamId = activeStreamId;
  activeStreamId = '';
  if (socket && streamId) socket.emit(CLIENT_EVENTS.STREAM_LOGS_CLOSE, { streamId });
  detachSocket();
}

function close() {
  stopStream();
  status.value = 'idle';
  isOpen.value = false;
}

function handleOpenUpdate(value: boolean) {
  if (value) {
    isOpen.value = true;
    return;
  }
  close();
}

async function start() {
  stopStream();
  const container = props.container;
  if (!container) return;
  lines.value = [];
  partialBuffers = { stdout: '', stderr: '' };
  errorMessage.value = '';
  autoScroll.value = true;
  const socket = nodesStore.socket;
  if (!socket?.connected) {
    status.value = 'error';
    errorMessage.value = '实时连接已断开';
    return;
  }
  status.value = 'connecting';
  const streamId = `logs_${crypto.randomUUID()}`;
  activeStreamId = streamId;
  boundSocket = socket;
  socket.on(CLIENT_EVENTS.STREAM_LOGS_DATA, onData);
  socket.on(CLIENT_EVENTS.STREAM_LOGS_END, onEnd);
  socket.on(CLIENT_EVENTS.STREAM_LOGS_ERROR, onError);

  const ack = await new Promise<LogStreamOpenAck>((resolve) => {
    let settled = false;
    const timer = window.setTimeout(() => {
      if (settled) return;
      settled = true;
      resolve({ ok: false, error: { code: 'timeout', message: '日志流连接超时' } });
    }, 12_000);
    socket.emit(
      CLIENT_EVENTS.STREAM_LOGS_START,
      { streamId, nodeId: props.nodeId, source: 'container', target: container.id, tail },
      (response: unknown) => {
        if (settled) return;
        settled = true;
        window.clearTimeout(timer);
        const parsed = response as LogStreamOpenAck | null;
        if (parsed && typeof parsed === 'object' && 'ok' in parsed) resolve(parsed);
        else resolve({ ok: false, error: { code: 'invalid_ack', message: '节点返回异常' } });
      },
    );
  });
  if (activeStreamId !== streamId) return;
  if (!ack.ok) {
    status.value = 'error';
    errorMessage.value = ack.error.message;
    return;
  }
  if (status.value === 'connecting') status.value = 'streaming';
}

function clearLines() {
  lines.value = [];
  partialBuffers = { stdout: '', stderr: '' };
}

function onScroll() {
  const viewport = logViewport.value;
  if (!viewport) return;
  autoScroll.value = viewport.scrollHeight - viewport.scrollTop - viewport.clientHeight < 28;
}

const statusText = computed(() => {
  switch (status.value) {
    case 'connecting':
      return '连接中';
    case 'streaming':
      return '实时';
    case 'ended':
      return '已结束';
    case 'error':
      return '失败';
    default:
      return '未连接';
  }
});

watch(
  () => props.open,
  (open) => {
    if (open) void nextTick(() => void start());
    else stopStream();
  },
);

onBeforeUnmount(stopStream);
</script>

<template>
  <UModal
    :open="isOpen"
    :ui="{
      content: 'flex h-[82vh] max-h-[760px] w-[94vw] max-w-[980px] flex-col overflow-hidden p-0',
      header: 'p-0',
      body: 'flex min-h-0 flex-1 flex-col p-0',
    }"
    @update:open="handleOpenUpdate"
  >
    <template #header>
      <div class="flex w-full items-center gap-2.5 border-b border-[var(--app-line)] py-2.5 pl-4 pr-2">
        <UIcon name="i-lucide-scroll-text" class="size-4 shrink-0 text-[var(--app-accent)]" />
        <h2 class="truncate text-[13.5px] font-semibold text-[var(--app-text)]">
          日志<span v-if="container" class="ml-2 font-mono text-[12px] font-normal text-[var(--app-text-2)]">{{ container.name }}</span>
        </h2>
        <span class="ml-1 flex items-center gap-1.5 font-mono text-[10.5px] text-[var(--app-text-3)]">
          <span
            class="size-1.5 rounded-full"
            :class="{
              'bg-[var(--app-accent)]': status === 'streaming',
              'bg-[var(--app-warn)]': status === 'connecting',
              'bg-[var(--app-danger)]': status === 'error',
              'bg-[var(--app-text-3)]': status === 'idle' || status === 'ended',
            }"
          />
          {{ statusText }}
        </span>
        <div class="ml-auto flex items-center gap-1">
          <UButton color="neutral" variant="ghost" square size="xs" icon="i-lucide-refresh-cw" aria-label="重新连接" title="重新连接" @click="start" />
          <UButton color="neutral" variant="ghost" square size="xs" icon="i-lucide-trash-2" aria-label="清空日志" title="清空" @click="clearLines" />
          <UButton color="neutral" variant="ghost" square size="sm" icon="i-lucide-x" aria-label="关闭" @click="close" />
        </div>
      </div>
    </template>

    <template #body>
      <div v-if="errorMessage" class="flex shrink-0 items-center justify-between gap-3 border-b border-[var(--app-line)] bg-[var(--app-danger-soft)] px-4 py-2 text-[12px] text-[var(--app-danger)]">
        <span class="truncate">{{ errorMessage }}</span>
        <button type="button" class="shrink-0 text-[var(--app-text-3)] hover:text-[var(--app-text)]" @click="errorMessage = ''">关闭</button>
      </div>
      <div ref="logViewport" class="min-h-0 flex-1 overflow-auto bg-[#0f1211] px-4 py-3" @scroll="onScroll">
        <div v-if="lines.length === 0" class="flex h-full items-center justify-center font-mono text-[11px] text-[#6e7a73]">
          {{ status === 'connecting' ? '正在连接' : status === 'error' ? '无法读取日志' : status === 'ended' ? '没有日志输出' : '等待日志输出' }}
        </div>
        <div v-else class="font-mono text-[11.5px] leading-[1.6] text-[#d2dad4]">
          <div
            v-for="line in lines"
            :key="line.key"
            class="whitespace-pre-wrap break-all"
            :class="line.stream === 'stderr' ? 'text-[#e09a90]' : ''"
          >{{ line.text || ' ' }}</div>
        </div>
      </div>
    </template>
  </UModal>
</template>
