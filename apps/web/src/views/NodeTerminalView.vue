<script setup lang="ts">
import {
  CLIENT_EVENTS,
  type PtyData,
  type PtyError,
  type PtyExit,
} from '@xekipanel/protocol';
import { FitAddon } from '@xterm/addon-fit';
import { WebLinksAddon } from '@xterm/addon-web-links';
import { Terminal, type IDisposable } from '@xterm/xterm';
import { useEventListener, useStorage } from '@vueuse/core';
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import type { Socket } from 'socket.io-client';
import { useNodesStore } from '@/stores/nodes';

interface TerminalTab {
  id: string;
  sessionId: string;
  title: string;
  targetContainerId: string | null;
  status: 'connecting' | 'connected' | 'exited' | 'error';
  acked: boolean;
  exitCode: number | null;
  error: string;
}

interface TerminalRuntime {
  term: Terminal;
  fit: FitAddon;
  opened: boolean;
  disposables: IDisposable[];
}

interface Snippet {
  id: string;
  name: string;
  command: string;
}

const BUILTIN_SNIPPETS: Snippet[] = [
  { id: 'builtin-uname', name: '系统信息', command: 'uname -a' },
  { id: 'builtin-disk', name: '磁盘占用', command: 'df -hT' },
  { id: 'builtin-memory', name: '内存使用', command: 'free -h' },
  { id: 'builtin-uptime', name: '负载与运行时间', command: 'uptime' },
  { id: 'builtin-ports', name: '监听端口', command: 'ss -tulpn' },
  { id: 'builtin-cpu', name: 'CPU 占用前 15', command: 'ps -eo pid,user,pcpu,pmem,comm --sort=-pcpu | head -n 16' },
];

const TERMINAL_THEME = {
  background: '#0f1211',
  foreground: '#d5ddd7',
  cursor: '#4fae8a',
  cursorAccent: '#0f1211',
  selectionBackground: 'rgba(79, 174, 138, 0.28)',
  black: '#1c211e',
  red: '#d97d72',
  green: '#4fae8a',
  yellow: '#cfa45c',
  blue: '#7d9fa8',
  magenta: '#b28aa8',
  cyan: '#78b3ad',
  white: '#c8d0ca',
  brightBlack: '#5e6a63',
  brightRed: '#ef9388',
  brightGreen: '#6bc2a0',
  brightYellow: '#e0b974',
  brightBlue: '#96b7bf',
  brightMagenta: '#c9a5c0',
  brightCyan: '#96cbc5',
  brightWhite: '#eef2ee',
};

const route = useRoute();
const router = useRouter();
const nodesStore = useNodesStore();

const nodeId = computed(() => String(route.params.nodeId ?? ''));
const node = computed(() => nodesStore.nodeById(nodeId.value));
const online = computed(() => node.value?.status === 'online');
const containerId = computed(() =>
  typeof route.query.container === 'string' && route.query.container.length > 0 ? route.query.container : null,
);
const containerLabel = computed(() => {
  if (!containerId.value) return '';
  if (typeof route.query.containerName === 'string' && route.query.containerName) return route.query.containerName;
  return containerId.value.length > 12 ? containerId.value.slice(0, 12) : containerId.value;
});
const terminalContextKey = computed(() => `${nodeId.value}|${containerId.value ?? ''}`);

const tabs = ref<TerminalTab[]>([]);
const activeTabId = ref<string | null>(null);
const runtimes = new Map<string, TerminalRuntime>();
const fallbackTimers = new Map<string, number>();
const tabSeq = ref(0);

const customSnippets = useStorage<Snippet[]>('xekipanel.terminal-snippets', []);
const snippetOpen = ref(false);
const snippetError = ref('');
const snippetForm = reactive({ name: '', command: '' });

let boundSocket: Socket | null = null;
let disposed = false;

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunk = 0x8000;
  for (let index = 0; index < bytes.length; index += chunk) {
    binary += String.fromCharCode(...bytes.subarray(index, index + chunk));
  }
  return btoa(binary);
}

function base64ToBytes(value: string): Uint8Array {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

function findTab(tabId: string): TerminalTab | undefined {
  return tabs.value.find((tab) => tab.id === tabId);
}

function findTabBySession(sessionId: string): TerminalTab | undefined {
  return tabs.value.find((tab) => tab.sessionId === sessionId);
}

function writeSystemLine(runtime: TerminalRuntime, text: string, tone: 'muted' | 'danger' = 'muted') {
  const code = tone === 'danger' ? '\x1b[38;5;203m' : '\x1b[2m';
  runtime.term.write(`\r\n${code}${text}\x1b[0m\r\n`);
}

function handlePtyData(message: PtyData) {
  const tab = findTabBySession(message.sessionId);
  if (!tab) return;
  const runtime = runtimes.get(tab.id);
  if (!runtime) return;
  if (tab.status === 'connecting') tab.status = 'connected';
  const timer = fallbackTimers.get(tab.id);
  if (timer) {
    window.clearTimeout(timer);
    fallbackTimers.delete(tab.id);
  }
  runtime.term.write(base64ToBytes(message.data));
}

function handlePtyExit(message: PtyExit) {
  const tab = findTabBySession(message.sessionId);
  if (!tab) return;
  const runtime = runtimes.get(tab.id);
  tab.status = 'exited';
  tab.exitCode = message.exitCode;
  if (runtime) {
    const suffix = message.signal ? ` · ${message.signal}` : '';
    writeSystemLine(runtime, `会话已结束 · 退出码 ${message.exitCode}${suffix}`);
  }
}

function handlePtyError(message: PtyError) {
  const tab = findTabBySession(message.sessionId);
  if (!tab) return;
  const runtime = runtimes.get(tab.id);
  tab.status = 'error';
  tab.error = message.message;
  if (runtime) writeSystemLine(runtime, message.message, 'danger');
}

function attachSocket(next: Socket | null) {
  if (next === boundSocket) return;
  if (boundSocket) {
    boundSocket.off(CLIENT_EVENTS.STREAM_PTY_DATA, handlePtyData);
    boundSocket.off(CLIENT_EVENTS.STREAM_PTY_EXIT, handlePtyExit);
    boundSocket.off(CLIENT_EVENTS.STREAM_PTY_ERROR, handlePtyError);
  }
  boundSocket = next;
  if (boundSocket) {
    boundSocket.on(CLIENT_EVENTS.STREAM_PTY_DATA, handlePtyData);
    boundSocket.on(CLIENT_EVENTS.STREAM_PTY_EXIT, handlePtyExit);
    boundSocket.on(CLIENT_EVENTS.STREAM_PTY_ERROR, handlePtyError);
  }
}

watch(
  () => nodesStore.socket,
  (next) => attachSocket(next ?? null),
  { immediate: true },
);

function createRuntime(tab: TerminalTab): TerminalRuntime {
  const term = new Terminal({
    fontFamily: '"JetBrains Mono Variable", "JetBrains Mono", ui-monospace, monospace',
    fontSize: 13,
    lineHeight: 1.35,
    letterSpacing: 0,
    cursorBlink: true,
    cursorStyle: 'bar',
    cursorInactiveStyle: 'outline',
    scrollback: 6000,
    theme: TERMINAL_THEME,
    allowTransparency: false,
  });
  const fit = new FitAddon();
  term.loadAddon(fit);
  term.loadAddon(new WebLinksAddon());

  const disposables: IDisposable[] = [];
  disposables.push(
    term.onData((data) => {
      const current = findTab(tab.id);
      const socket = nodesStore.socket;
      if (!current?.acked || current.status === 'exited' || current.status === 'error' || !socket?.connected) return;
      socket.emit(CLIENT_EVENTS.STREAM_PTY_INPUT, {
        sessionId: tab.sessionId,
        data: bytesToBase64(new TextEncoder().encode(data)),
      });
    }),
  );
  disposables.push(
    term.onResize(({ cols, rows }) => {
      const current = findTab(tab.id);
      const socket = nodesStore.socket;
      if (!current?.acked || current.status === 'exited' || current.status === 'error' || !socket?.connected) return;
      if (cols < 20 || rows < 5 || cols > 500 || rows > 200) return;
      socket.emit(CLIENT_EVENTS.STREAM_PTY_RESIZE, { sessionId: tab.sessionId, cols, rows });
    }),
  );

  return { term, fit, opened: false, disposables };
}

function fitTab(tabId: string) {
  const runtime = runtimes.get(tabId);
  const host = hostEls.get(tabId);
  if (!runtime || !runtime.opened || !host || host.clientWidth === 0 || host.clientHeight === 0) return;
  try {
    runtime.fit.fit();
  } catch {
    // The host may be mid-transition; the next resize/activation retries.
  }
}

async function openSession(tab: TerminalTab, runtime: TerminalRuntime) {
  const targetNodeId = nodeId.value;
  try {
    runtime.fit.fit();
  } catch {
    // Ignore fit errors before layout settles.
  }
  const cols = Math.min(500, Math.max(20, runtime.term.cols || 100));
  const rows = Math.min(200, Math.max(5, runtime.term.rows || 30));
  const ack = await nodesStore.openPty({
    sessionId: tab.sessionId,
    nodeId: targetNodeId,
    cols,
    rows,
    ...(tab.targetContainerId ? { containerId: tab.targetContainerId } : {}),
  });
  if (disposed) return;
  const current = findTab(tab.id);
  if (!current) return;
  if (!ack.ok) {
    current.status = 'error';
    current.error = ack.error.message;
    writeSystemLine(runtime, ack.error.message, 'danger');
    return;
  }
  current.acked = true;
  // Keep the startup overlay until the shell prints its first prompt; fall back if it is silent.
  if (current.status === 'connecting') {
    const timer = window.setTimeout(() => {
      fallbackTimers.delete(tab.id);
      const latest = findTab(tab.id);
      if (latest?.status === 'connecting') latest.status = 'connected';
    }, 2500);
    fallbackTimers.set(tab.id, timer);
  }
  try {
    runtime.fit.fit();
  } catch {
    // Ignore fit errors.
  }
  const socket = nodesStore.socket;
  if (socket?.connected) {
    socket.emit(CLIENT_EVENTS.STREAM_PTY_RESIZE, {
      sessionId: current.sessionId,
      cols: runtime.term.cols,
      rows: runtime.term.rows,
    });
  }
  if (activeTabId.value === tab.id) runtime.term.focus();
}

const hostEls = new Map<string, HTMLElement>();

function bindHost(tabId: string, element: Element | { $el?: Element } | null) {
  const host = element instanceof HTMLElement ? element : null;
  if (!host) {
    hostEls.delete(tabId);
    return;
  }
  hostEls.set(tabId, host);
  const runtime = runtimes.get(tabId);
  const tab = findTab(tabId);
  if (!runtime || !tab || runtime.opened) return;
  runtime.opened = true;
  runtime.term.open(host);
  try {
    runtime.fit.fit();
  } catch {
    // Ignore fit errors; resize events will settle dimensions.
  }
  void openSession(tab, runtime);
}

function addTab() {
  if (!online.value || !nodesStore.realtimeConnected) return;
  tabSeq.value += 1;
  const targetContainer = containerId.value;
  const title = targetContainer
    ? tabSeq.value === 1
      ? containerLabel.value
      : `${containerLabel.value} · ${tabSeq.value}`
    : `终端 ${tabSeq.value}`;
  const tab: TerminalTab = {
    id: crypto.randomUUID(),
    sessionId: crypto.randomUUID(),
    title,
    targetContainerId: targetContainer,
    status: 'connecting',
    acked: false,
    exitCode: null,
    error: '',
  };
  const runtime = createRuntime(tab);
  activeTabId.value = tab.id;
  tabs.value.push(tab);
  runtimes.set(tab.id, runtime);
}

async function activateTab(tabId: string) {
  activeTabId.value = tabId;
  await nextTick();
  fitTab(tabId);
  runtimes.get(tabId)?.term.focus();
}

function closeTab(tabId: string) {
  const index = tabs.value.findIndex((tab) => tab.id === tabId);
  if (index < 0) return;
  const tab = tabs.value[index]!;
  const socket = nodesStore.socket;
  if (socket?.connected) socket.emit(CLIENT_EVENTS.STREAM_PTY_CLOSE, { sessionId: tab.sessionId });
  const fallbackTimer = fallbackTimers.get(tabId);
  if (fallbackTimer) {
    window.clearTimeout(fallbackTimer);
    fallbackTimers.delete(tabId);
  }
  const runtime = runtimes.get(tabId);
  if (runtime) {
    for (const disposable of runtime.disposables) disposable.dispose();
    runtime.term.dispose();
    runtimes.delete(tabId);
  }
  hostEls.delete(tabId);
  tabs.value.splice(index, 1);
  if (tabs.value.length === 0) tabSeq.value = 0;
  if (activeTabId.value === tabId) {
    const next = tabs.value[Math.min(index, tabs.value.length - 1)] ?? null;
    activeTabId.value = next?.id ?? null;
    if (next) void activateTab(next.id);
  }
}

function closeAllTabs() {
  for (const tab of [...tabs.value]) closeTab(tab.id);
  activeTabId.value = null;
  tabSeq.value = 0;
}

watch(
  [terminalContextKey, online, () => nodesStore.realtimeConnected],
  ([currentContext, isOnline, connected], previous) => {
    const contextChanged = previous ? currentContext !== previous[0] : false;
    if (contextChanged || !isOnline || !connected) closeAllTabs();
    if (!isOnline || !connected) return;
    if (tabs.value.length === 0) {
      void nextTick(() => {
        if (
          !disposed &&
          nodesStore.realtimeConnected &&
          online.value &&
          terminalContextKey.value === currentContext &&
          tabs.value.length === 0
        ) {
          addTab();
        }
      });
    }
  },
  { immediate: true },
);

async function recheckNode() {
  try {
    await nodesStore.fetchNodes();
  } catch {
    // The next realtime snapshot or manual retry will refresh the status.
  }
}

function sendSnippet(command: string) {
  const tab = tabs.value.find((item) => item.id === activeTabId.value);
  const socket = nodesStore.socket;
  if (!tab || tab.status !== 'connected' || !socket?.connected) return;
  // Sending CR as a raw PTY input executes the command; bracketed paste would only insert it into the shell buffer.
  socket.emit(CLIENT_EVENTS.STREAM_PTY_INPUT, {
    sessionId: tab.sessionId,
    data: bytesToBase64(new TextEncoder().encode(`${command}\r`)),
  });
  runtimes.get(tab.id)?.term.focus();
}

const snippetMenuItems = computed(() => {
  const builtin = BUILTIN_SNIPPETS.map((snippet) => ({
    label: snippet.name,
    description: snippet.command,
    onSelect: () => sendSnippet(snippet.command),
  }));
  const custom = customSnippets.value.map((snippet) => ({
    label: snippet.name,
    description: snippet.command,
    onSelect: () => sendSnippet(snippet.command),
  }));
  const rows: unknown[] = [builtin];
  if (custom.length > 0) rows.push([{ type: 'label', label: '自定义' }, ...custom]);
  rows.push([{ label: '管理片段', icon: 'i-lucide-list-plus', onSelect: () => (snippetOpen.value = true) }]);
  return rows;
});

function saveSnippet() {
  snippetError.value = '';
  const name = snippetForm.name.trim();
  const command = snippetForm.command.trim();
  if (!name || !command) {
    snippetError.value = '请填写名称和命令';
    return;
  }
  if (customSnippets.value.length >= 30) {
    snippetError.value = '自定义片段最多 30 个';
    return;
  }
  customSnippets.value = [...customSnippets.value, { id: crypto.randomUUID(), name: name.slice(0, 60), command: command.slice(0, 500) }];
  snippetForm.name = '';
  snippetForm.command = '';
}

function deleteSnippet(id: string) {
  customSnippets.value = customSnippets.value.filter((snippet) => snippet.id !== id);
}

useEventListener(window, 'resize', () => {
  if (activeTabId.value) fitTab(activeTabId.value);
});

onMounted(() => {
  void document.fonts?.ready.then(() => {
    if (activeTabId.value) fitTab(activeTabId.value);
  });
});

onBeforeUnmount(() => {
  disposed = true;
  closeAllTabs();
  attachSocket(null);
});
</script>

<template>
  <div class="flex h-full min-h-0 flex-col px-4 py-4 sm:px-6">
    <div class="mb-3 flex items-center gap-3">
      <h1 class="page-title">终端</h1>
      <span class="hidden items-center gap-1.5 font-mono text-[11px] text-[var(--app-text-3)] sm:inline-flex">
        <span class="status-dot" :data-online="online" />
        {{ node?.name ?? '--' }}
      </span>
      <span v-if="containerId" class="chip">容器 · {{ containerLabel }}</span>
    </div>

    <div class="panel flex min-h-0 flex-1 flex-col overflow-hidden">
      <div class="flex h-9 shrink-0 items-stretch border-b border-[var(--app-line)] bg-[var(--app-panel-2)]">
        <div class="flex min-w-0 flex-1 items-stretch overflow-x-auto" role="tablist" aria-label="终端会话">
          <div
            v-for="tab in tabs"
            :key="tab.id"
            class="group flex h-full min-w-[116px] max-w-[184px] cursor-pointer items-center gap-2 border-r border-[var(--app-line)] px-3 text-[12px] transition-colors duration-150"
            :class="
              tab.id === activeTabId
                ? 'bg-[var(--app-panel)] text-[var(--app-text)] shadow-[inset_0_1px_0_var(--app-accent)]'
                : 'text-[var(--app-text-3)] hover:bg-[color-mix(in_srgb,var(--app-panel)_55%,transparent)] hover:text-[var(--app-text-2)]'
            "
            role="tab"
            :aria-selected="tab.id === activeTabId"
            tabindex="0"
            @click="activateTab(tab.id)"
            @keydown.enter="activateTab(tab.id)"
          >
            <span
              class="size-1.5 shrink-0 rounded-full"
              :class="{
                'bg-[#4fae8a]': tab.status === 'connected',
                'bg-[#cfa45c]': tab.status === 'connecting',
                'bg-[#d97d72]': tab.status === 'error',
                'bg-[#5a655e]': tab.status === 'exited',
              }"
            />
            <span class="min-w-0 flex-1 truncate">{{ tab.title }}</span>
            <button
              type="button"
              class="flex size-4 shrink-0 items-center justify-center rounded-[3px] text-[var(--app-text-3)] opacity-70 transition-colors duration-150 hover:bg-[var(--app-panel-3)] hover:text-[var(--app-text)] hover:opacity-100"
              aria-label="关闭终端"
              @click.stop="closeTab(tab.id)"
            >
              <UIcon name="i-lucide-x" class="size-3" />
            </button>
          </div>
          <button
            v-if="online"
            type="button"
            class="flex h-full w-9 shrink-0 items-center justify-center text-[var(--app-text-3)] transition-colors duration-150 hover:bg-[var(--app-panel)] hover:text-[var(--app-text)]"
            aria-label="新建终端"
            title="新建终端"
            @click="addTab"
          >
            <UIcon name="i-lucide-plus" class="size-3.5" />
          </button>
        </div>

        <div class="flex shrink-0 items-center border-l border-[var(--app-line)] px-1.5">
          <UDropdownMenu :items="snippetMenuItems" :ui="{ content: 'max-w-[340px]' }">
            <button
              type="button"
              class="flex h-7 items-center gap-1.5 rounded-[4px] px-2 text-[11.5px] text-[var(--app-text-2)] transition-colors duration-150 hover:bg-[var(--app-panel)] hover:text-[var(--app-text)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--app-accent)]"
            >
              <UIcon name="i-lucide-book-open" class="size-3.5" />
              片段
            </button>
          </UDropdownMenu>
        </div>
      </div>

      <div class="relative min-h-0 flex-1 bg-[#0f1211]">
        <template v-if="nodesStore.loaded && node && online">
          <template v-if="nodesStore.realtimeConnected">
            <div v-for="tab in tabs" v-show="tab.id === activeTabId" :key="tab.id" class="absolute inset-0">
              <div :ref="(element) => bindHost(tab.id, element as Element | null)" class="h-full w-full" />
              <div
                v-if="tab.status === 'connecting'"
                class="pointer-events-none absolute inset-0 flex items-center justify-center gap-2 bg-[#0f1211] font-mono text-[11px] text-[#8b9790]"
              >
                <span class="size-3.5 animate-spin rounded-full border border-[#34403a] border-t-[#4fae8a]" />
                正在启动 Shell
              </div>
            </div>

            <div v-if="tabs.length === 0" class="flex h-full flex-col items-center justify-center gap-3">
              <p class="text-[12.5px] text-[#8b9790]">没有终端会话</p>
              <UButton color="primary" icon="i-lucide-plus" @click="addTab">新建终端</UButton>
            </div>
          </template>
          <div v-else class="flex h-full items-center justify-center gap-2 font-mono text-[11px] text-[#8b9790]">
            <span class="size-3.5 animate-spin rounded-full border border-[#34403a] border-t-[#4fae8a]" />
            正在连接
          </div>
        </template>

        <div v-else-if="!nodesStore.loaded" class="flex h-full items-center justify-center font-mono text-[11px] text-[#707b74]">
          加载中
        </div>

        <div v-else class="flex h-full flex-col items-center justify-center gap-3">
          <template v-if="!node">
            <UIcon name="i-lucide-server" class="size-6 text-[#59635d]" />
            <p class="text-[12.5px] text-[#9ea7a1]">节点不存在</p>
            <UButton color="neutral" variant="outline" icon="i-lucide-arrow-left" @click="router.push({ name: 'dashboard' })">
              返回节点列表
            </UButton>
          </template>
          <template v-else>
            <span class="status-dot" data-online="false" />
            <p class="text-[12.5px] text-[#9ea7a1]">节点离线</p>
            <UButton color="neutral" variant="outline" icon="i-lucide-rotate-cw" @click="recheckNode">重新检测</UButton>
          </template>
        </div>
      </div>
    </div>

    <UModal
      v-model:open="snippetOpen"
      :ui="{
        content: 'max-w-[520px] overflow-hidden p-0',
        header: 'p-0',
        body: 'p-0',
        footer: 'border-t border-[var(--app-line)] px-4 py-3',
      }"
    >
      <template #header="{ close }">
        <div class="flex w-full items-center justify-between border-b border-[var(--app-line)] py-3 pl-4 pr-2">
          <h2 class="text-[14px] font-semibold text-[var(--app-text)]">命令片段</h2>
          <UButton color="neutral" variant="ghost" square size="sm" icon="i-lucide-x" aria-label="关闭" @click="close" />
        </div>
      </template>
      <template #body>
        <div class="max-h-[440px] overflow-y-auto">
          <div v-if="customSnippets.length === 0" class="px-4 py-5 text-center text-[12px] text-[var(--app-text-3)]">
            暂无自定义片段
          </div>
          <ul v-else class="divide-y divide-[var(--app-line)]">
            <li v-for="snippet in customSnippets" :key="snippet.id" class="flex items-center gap-3 px-4 py-2.5">
              <div class="min-w-0 flex-1">
                <p class="truncate text-[12.5px] font-medium text-[var(--app-text)]">{{ snippet.name }}</p>
                <p class="truncate font-mono text-[10.5px] text-[var(--app-text-3)]">{{ snippet.command }}</p>
              </div>
              <UButton color="neutral" variant="ghost" size="xs" icon="i-lucide-play" @click="sendSnippet(snippet.command); snippetOpen = false">
                执行
              </UButton>
              <UButton
                color="neutral"
                variant="ghost"
                square
                size="xs"
                icon="i-lucide-trash-2"
                aria-label="删除片段"
                @click="deleteSnippet(snippet.id)"
              />
            </li>
          </ul>

          <div class="space-y-3 border-t border-[var(--app-line)] px-4 py-4">
            <div class="grid grid-cols-1 gap-3 sm:grid-cols-[140px_1fr]">
              <label class="block">
                <span class="field-label mb-1.5 block">名称</span>
                <input v-model="snippetForm.name" class="field-input h-8 text-[12px]" maxlength="60" placeholder="磁盘占用" />
              </label>
              <label class="block">
                <span class="field-label mb-1.5 block">命令</span>
                <input
                  v-model="snippetForm.command"
                  class="field-input h-8 font-mono text-[11.5px]"
                  maxlength="500"
                  placeholder="df -hT"
                  @keydown.enter.prevent="saveSnippet"
                />
              </label>
            </div>
            <p v-if="snippetError" class="text-[12px] text-[var(--app-danger)]">{{ snippetError }}</p>
          </div>
        </div>
      </template>
      <template #footer>
        <div class="flex w-full items-center justify-end gap-2">
          <UButton color="neutral" variant="ghost" @click="snippetOpen = false">关闭</UButton>
          <UButton color="primary" icon="i-lucide-save" @click="saveSnippet">保存</UButton>
        </div>
      </template>
    </UModal>
  </div>
</template>
