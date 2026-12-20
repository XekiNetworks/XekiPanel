<script setup lang="ts">
import { CLIENT_EVENTS, type LogStreamData, type LogStreamEnd, type LogStreamError, type LogStreamStart } from '@xekipanel/protocol';
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue';
import type { Socket } from 'socket.io-client';
import { useNodesStore } from '@/stores/nodes';

interface LogLine {
  stream: 'stdout' | 'stderr';
  text: string;
}

const MAX_LINES = 1500;
const TAIL_OPTIONS = [100, 500, 2000];
const ANSI_PATTERN = /\x1b\[[0-9;?]*[ -/]*[@-~]/g;

const props = defineProps<{ open: boolean; nodeId: string; containerId: string; containerName: string }>();
const emit = defineEmits<{ 'update:open': [value: boolean] }>();

const isOpen = computed({
  get: () => props.open,
  set: (value: boolean) => emit('update:open', value),
});

const nodesStore = useNodesStore();
const lines = ref<LogLine[]>([]);
const tail = ref(500);
const status = ref<'connecting' | 'streaming' | 'ended' | 'error' | 'closed'>('closed');
const errorMessage = ref('');
const endReason = ref('');
const logPanel = ref<HTMLDivElement | null>(null);
const autoScroll = ref(true);

let attachedSocket: Socket | null = null;
let activeStreamId: string | null = null;
const carry: Record<'stdout' | 'stderr', string> = { stdout: '', stderr: '' };
const decoders: Record<'stdout' | 'stderr', TextDecoder> = {
  stdout: new TextDecoder('utf-8'),
  stderr: new TextDecoder('utf-8'),
};

const statusText = computed(() => {
  switch (status.value) {
    case 'connecting':
      return '连接中';
    case 'streaming':
      return '实时';
    case 'ended':
      return '已结束';
    case 'error':
      return '异常';
    default:
      return '已关闭';
  }
});

const statusColor = computed(() => {
  switch (status.value) {
    case 'streaming':
      return '#4fae8a';
    case 'connecting':
    case 'ended':
      return '#cfa45c';
    case 'error':
      return '#d97d72';
    default:
      return '#707b74';
  }
});

function base64ToBytes(value: string): Uint8Array {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

function trimLines() {
  if (lines.value.length > MAX_LINES) {
    lines.value.splice(0, lines.value.length - MAX_LINES);
  }
}

function scrollToBottom() {
  if (!autoScroll.value) return;
  void nextTick(() => {
    const panel = logPanel.value;
    if (panel) panel.scrollTop = panel.scrollHeight;
  });
}

function pushLine(stream: 'stdout' | 'stderr', raw: string) {
  const text = raw.replace(ANSI_PATTERN, '').replace(/\r$/, '');
  lines.value.push({ stream, text });
  trimLines();
}

function appendChunk(stream: 'stdout' | 'stderr', text: string) {
  carry[stream] += text;
  let index = carry[stream].indexOf('\n');
  while (index >= 0) {
    pushLine(stream, carry[stream].slice(0, index));
    carry[stream] = carry[stream].slice(index + 1);
    index = carry[stream].indexOf('\n');
  }
  if (carry[stream].length > 16_384) {
    pushLine(stream, carry[stream]);
    carry[stream] = '';
  }
  scrollToBottom();
}

function flushCarry() {
  for (const stream of ['stdout', 'stderr'] as const) {
    if (carry[stream].length > 0) {
      pushLine(stream, carry[stream]);
      carry[stream] = '';
    }
  }
  scrollToBottom();
}

function handleData(message: LogStreamData) {
  if (!activeStreamId || message.streamId !== activeStreamId) return;
  const text = decoders[message.stream].decode(base64ToBytes(message.data), { stream: true });
  if (text) appendChunk(message.stream, text);
}

function handleEnd(message: LogStreamEnd) {
  if (!activeStreamId || message.streamId !== activeStreamId) return;
  flushCarry();
  activeStreamId = null;
  if (status.value !== 'error') {
    status.value = 'ended';
    endReason.value = message.reason === 'eof' ? '日志流已结束' : '日志流已关闭';
  }
  scrollToBottom();
}

function handleError(message: LogStreamError) {
  if (!activeStreamId || message.streamId !== activeStreamId) return;
  status.value = 'error';
  errorMessage.value = message.message;
  scrollToBottom();
}

function handleDisconnect() {
  if (!props.open) return;
  if (status.value === 'streaming' || status.value === 'connecting') {
    status.value = 'error';
    errorMessage.value = '实时连接已断开';
    activeStreamId = null;
  }
}

function detachSocket() {
  if (!attachedSocket) return;
  attachedSocket.off(CLIENT_EVENTS.STREAM_LOGS_DATA, handleData);
  attachedSocket.off(CLIENT_EVENTS.STREAM_LOGS_END, handleEnd);
  attachedSocket.off(CLIENT_EVENTS.STREAM_LOGS_ERROR, handleError);
  attachedSocket.off('disconnect', handleDisconnect);
  attachedSocket = null;
}

function attachSocket(socket: Socket) {
  detachSocket();
  attachedSocket = socket;
  socket.on(CLIENT_EVENTS.STREAM_LOGS_DATA, handleData);
  socket.on(CLIENT_EVENTS.STREAM_LOGS_END, handleEnd);
  socket.on(CLIENT_EVENTS.STREAM_LOGS_ERROR, handleError);
  socket.on('disconnect', handleDisconnect);
}

function stop(notifyAgent = true) {
  if (activeStreamId) {
    const streamId = activeStreamId;
    activeStreamId = null;
    if (notifyAgent && attachedSocket?.connected) {
      attachedSocket.emit(CLIENT_EVENTS.STREAM_LOGS_CLOSE, { streamId });
    }
  }
  detachSocket();
  status.value = 'closed';
}

function start() {
  if (!props.open || !props.containerId) return;
  stop(true);
  lines.value = [];
  carry.stdout = '';
  carry.stderr = '';
  decoders.stdout = new TextDecoder('utf-8');
  decoders.stderr = new TextDecoder('utf-8');
  errorMessage.value = '';
  endReason.value = '';
  autoScroll.value = true;
  const socket = nodesStore.socket;
  if (!socket?.connected) {
    status.value = 'error';
    errorMessage.value = '实时连接已断开';
    return;
  }
  const streamId = `logs_${crypto.randomUUID()}`;
  activeStreamId = streamId;
  status.value = 'connecting';
  attachSocket(socket);
  const payload: LogStreamStart = {
    streamId,
    nodeId: props.nodeId,
    source: 'container',
    target: props.containerId,
    tail: tail.value,
  };
  socket.emit(CLIENT_EVENTS.STREAM_LOGS_START, payload, (ack: unknown) => {
    if (activeStreamId !== streamId) return;
    const parsed = ack as { ok?: boolean; error?: { message?: string } } | null;
    if (parsed?.ok) {
      status.value = 'streaming';
      return;
    }
    status.value = 'error';
    errorMessage.value = parsed?.error?.message ?? '日志流启动失败';
  });
}

function clearLines() {
  lines.value = [];
  carry.stdout = '';
  carry.stderr = '';
  autoScroll.value = true;
}

function onScroll() {
  const panel = logPanel.value;
  if (!panel) return;
  autoScroll.value = panel.scrollHeight - panel.scrollTop - panel.clientHeight < 24;
}

watch(tail, () => {
  if (props.open) start();
});

watch(
  () => [props.open, props.containerId, props.nodeId, nodesStore.socket] as const,
  ([open]) => {
    if (open) start();
    else stop(true);
  },
);

onBeforeUnmount(() => stop(true));
</script>

<template>
  <UModal
    :open="isOpen"
    :ui="{
      content: 'w-[94vw] max-w-[1100px] overflow-hidden p-0',
      header: 'p-0',
      body: 'p-0',
    }"
    @update:open="(value: boolean) => (isOpen = value)"
  >
    <template #header="{ close }">
      <div class="flex w-full items-center justify-between gap-3 border-b border-[var(--app-line)] py-3 pl-4 pr-2">
        <div class="flex min-w-0 items-center gap-2.5">
          <UIcon name="i-lucide-scroll-text" class="size-4 shrink-0 text-[var(--app-accent)]" />
          <h2 class="truncate text-[14px] font-semibold text-[var(--app-text)]">日志 · {{ containerName || containerId.slice(0, 12) }}</h2>
        </div>
        <UButton color="neutral" variant="ghost" square size="sm" icon="i-lucide-x" aria-label="关闭" @click="close" />
      </div>
    </template>

    <template #body>
      <div class="flex h-[64vh] min-h-[380px] flex-col">
        <div class="flex shrink-0 flex-wrap items-center gap-2 border-b border-[var(--app-line)] px-3 py-2">
          <div class="segmented">
            <button
              v-for="option in TAIL_OPTIONS"
              :key="option"
              type="button"
              :data-active="tail === option"
              @click="tail = option"
            >
              {{ option }} 行
            </button>
          </div>
          <span class="flex items-center gap-1.5 text-[11px] text-[var(--app-text-3)]">
            <span class="size-1.5 rounded-full" :style="{ backgroundColor: statusColor }" />
            {{ statusText }}
          </span>
          <div class="ml-auto flex items-center gap-1">
            <UButton color="neutral" variant="ghost" size="xs" icon="i-lucide-eraser" @click="clearLines">清空</UButton>
            <UButton color="neutral" variant="ghost" size="xs" icon="i-lucide-rotate-cw" @click="start">重新连接</UButton>
          </div>
        </div>

        <div
          ref="logPanel"
          class="min-h-0 flex-1 overflow-auto bg-[#0f1211] px-3 py-2.5 font-mono text-[11.5px] leading-[1.6]"
          @scroll="onScroll"
        >
          <div v-if="errorMessage" class="mb-2 rounded-[3px] border border-[#5a2f2b] bg-[#2d1f1d] px-2 py-1.5 text-[#e08c82]">
            {{ errorMessage }}
          </div>
          <div v-if="lines.length === 0 && !errorMessage" class="flex h-full items-center justify-center text-[11.5px] text-[#707b74]">
            {{ status === 'connecting' ? '正在连接日志流' : '暂无日志' }}
          </div>
          <div
            v-for="(line, index) in lines"
            :key="index"
            class="whitespace-pre-wrap break-all"
            :class="line.stream === 'stderr' ? 'text-[#d97d72]' : 'text-[#c8d0ca]'"
          >{{ line.text || ' ' }}</div>
          <div v-if="endReason && status === 'ended'" class="mt-1 text-[#707b74]">— {{ endReason }} —</div>
        </div>
      </div>
    </template>
  </UModal>
</template>
