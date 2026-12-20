<script setup lang="ts">
import type { FileEntry } from '@xekipanel/protocol';
import * as monaco from 'monaco-editor';
import editorWorker from 'monaco-editor/editor/editor.worker.js?worker';
import cssWorker from 'monaco-editor/language/css/css.worker.js?worker';
import htmlWorker from 'monaco-editor/language/html/html.worker.js?worker';
import jsonWorker from 'monaco-editor/language/json/json.worker.js?worker';
import tsWorker from 'monaco-editor/language/typescript/ts.worker.js?worker';
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { api } from '@/api';
import { useTheme } from '@/composables/useTheme';
import { formatBytes } from '@/utils/format';
import { basenameRemotePath } from '@/utils/remotePath';

(self as unknown as { MonacoEnvironment: { getWorker: (_moduleId: string, label: string) => Worker } }).MonacoEnvironment = {
  getWorker(_moduleId: string, label: string) {
    if (label === 'json') return new jsonWorker();
    if (label === 'css' || label === 'scss' || label === 'less') return new cssWorker();
    if (label === 'html' || label === 'handlebars' || label === 'razor') return new htmlWorker();
    if (label === 'typescript' || label === 'javascript') return new tsWorker();
    return new editorWorker();
  },
};

monaco.editor.defineTheme('xekipanel-dark', {
  base: 'vs-dark',
  inherit: true,
  rules: [
    { token: 'comment', foreground: '6b7871', fontStyle: 'italic' },
    { token: 'keyword', foreground: '72b79d' },
    { token: 'string', foreground: 'cdb27a' },
    { token: 'number', foreground: 'd59476' },
    { token: 'type', foreground: '96b4bf' },
    { token: 'tag', foreground: '72b79d' },
    { token: 'attribute.name', foreground: 'a8bbb2' },
    { token: 'variable', foreground: 'd5ddd7' },
  ],
  colors: {
    'editor.background': '#101312',
    'editor.foreground': '#d5ddd7',
    'editorLineNumber.foreground': '#465049',
    'editorLineNumber.activeForeground': '#98a49d',
    'editor.lineHighlightBackground': '#161c19',
    'editor.selectionBackground': '#1f3a30',
    'editor.inactiveSelectionBackground': '#1a2b25',
    'editorCursor.foreground': '#4fae8a',
    'editorIndentGuide.background1': '#1f2723',
    'editorIndentGuide.activeBackground1': '#36433c',
    'editorWidget.background': '#171c19',
    'editorWidget.border': '#2c3631',
    'editorSuggestWidget.background': '#171c19',
    'editorSuggestWidget.border': '#2c3631',
    'editorHoverWidget.background': '#171c19',
    'editorHoverWidget.border': '#2c3631',
    'scrollbarSlider.background': '#33403a88',
    'scrollbarSlider.hoverBackground': '#46564eaa',
    'scrollbarSlider.activeBackground': '#5b6e64cc',
    'minimap.background': '#101312',
  },
});

monaco.editor.defineTheme('xekipanel-light', {
  base: 'vs',
  inherit: true,
  rules: [
    { token: 'comment', foreground: '7c8780', fontStyle: 'italic' },
    { token: 'keyword', foreground: '17654a' },
    { token: 'string', foreground: '8a6420' },
    { token: 'number', foreground: 'a0522d' },
    { token: 'type', foreground: '3f6470' },
    { token: 'tag', foreground: '17654a' },
  ],
  colors: {
    'editor.background': '#fbfbf9',
    'editor.foreground': '#1b1f1c',
    'editorLineNumber.foreground': '#a6aea8',
    'editorLineNumber.activeForeground': '#4f5852',
    'editor.lineHighlightBackground': '#f2f3ef',
    'editor.selectionBackground': '#cfe4da',
    'editor.inactiveSelectionBackground': '#e2ece7',
    'editorCursor.foreground': '#1f7a5c',
    'editorIndentGuide.background1': '#e8ebe6',
    'editorIndentGuide.activeBackground1': '#c6cdc7',
    'editorWidget.background': '#fdfdfb',
    'editorWidget.border': '#c6cbc3',
    'editorSuggestWidget.background': '#fdfdfb',
    'editorSuggestWidget.border': '#c6cbc3',
    'editorHoverWidget.background': '#fdfdfb',
    'editorHoverWidget.border': '#c6cbc3',
    'scrollbarSlider.background': '#c6cbc388',
    'scrollbarSlider.hoverBackground': '#aab2acaa',
    'minimap.background': '#fbfbf9',
  },
});

const props = defineProps<{ open: boolean; nodeId: string; file: FileEntry | null }>();
const emit = defineEmits<{ 'update:open': [value: boolean]; saved: [] }>();

const { isDark } = useTheme();
const editorHost = ref<HTMLDivElement | null>(null);

const loading = ref(false);
const loadError = ref('');
const saving = ref(false);
const saveError = ref('');
const discardPrompt = ref(false);
const content = ref('');
const savedContent = ref('');
const loadedPath = ref('');
const loadedName = ref('');
const mtime = ref(0);
const size = ref(0);
const mode = ref('');
const dirty = computed(() => Boolean(loadedPath.value) && content.value !== savedContent.value);

let editor: monaco.editor.IStandaloneCodeEditor | null = null;
let model: monaco.editor.ITextModel | null = null;
let changeSub: monaco.IDisposable | null = null;

const LANGUAGE_BY_EXTENSION: Record<string, string> = {
  json: 'json',
  jsonc: 'json',
  yaml: 'yaml',
  yml: 'yaml',
  toml: 'ini',
  ini: 'ini',
  conf: 'ini',
  cfg: 'ini',
  env: 'ini',
  properties: 'ini',
  sh: 'shell',
  bash: 'shell',
  zsh: 'shell',
  js: 'javascript',
  mjs: 'javascript',
  cjs: 'javascript',
  jsx: 'javascript',
  ts: 'typescript',
  tsx: 'typescript',
  py: 'python',
  go: 'go',
  html: 'html',
  htm: 'html',
  vue: 'html',
  xml: 'xml',
  svg: 'xml',
  css: 'css',
  scss: 'scss',
  less: 'less',
  md: 'markdown',
  markdown: 'markdown',
  sql: 'sql',
  c: 'c',
  h: 'c',
  cpp: 'cpp',
  cc: 'cpp',
  hpp: 'cpp',
  rs: 'rust',
  java: 'java',
  php: 'php',
  rb: 'ruby',
  lua: 'lua',
  dockerfile: 'dockerfile',
  nginx: 'nginx',
};

function detectLanguage(name: string): string {
  const lower = name.toLowerCase();
  if (lower === 'dockerfile' || lower.startsWith('dockerfile.')) return 'dockerfile';
  if (lower === 'nginx.conf') return 'nginx';
  if (lower === 'caddyfile') return 'plaintext';
  const ext = lower.includes('.') ? lower.slice(lower.lastIndexOf('.') + 1) : '';
  return LANGUAGE_BY_EXTENSION[ext] ?? 'plaintext';
}

function applyTheme() {
  monaco.editor.setTheme(isDark.value ? 'xekipanel-dark' : 'xekipanel-light');
}

async function loadFile() {
  const file = props.file;
  if (!file) return;
  loading.value = true;
  loadError.value = '';
  saveError.value = '';
  discardPrompt.value = false;
  loadedPath.value = '';
  loadedName.value = file.name;
  try {
    const result = await api.readFile(props.nodeId, file.path);
    loadedPath.value = result.path;
    loadedName.value = basenameRemotePath(result.path);
    mtime.value = result.modifiedAt;
    size.value = result.size;
    mode.value = result.mode;
    content.value = result.content;
    savedContent.value = result.content;
    if (model) {
      monaco.editor.setModelLanguage(model, detectLanguage(loadedName.value));
      model.setValue(result.content);
      editor?.setPosition({ lineNumber: 1, column: 1 });
      editor?.revealLine(1);
    }
  } catch (error) {
    loadError.value = error instanceof Error ? error.message : '文件加载失败';
  } finally {
    loading.value = false;
  }
  ensureEditor();
}

function ensureEditor() {
  if (editor || !editorHost.value) return;
  editor = monaco.editor.create(editorHost.value, {
    value: content.value,
    language: detectLanguage(loadedName.value),
    theme: isDark.value ? 'xekipanel-dark' : 'xekipanel-light',
    automaticLayout: true,
    fontFamily: '"JetBrains Mono Variable", "JetBrains Mono", ui-monospace, monospace',
    fontSize: 12.5,
    lineHeight: 20,
    fontLigatures: true,
    minimap: { enabled: false },
    scrollBeyondLastLine: false,
    smoothScrolling: true,
    cursorBlinking: 'smooth',
    cursorSmoothCaretAnimation: 'on',
    renderLineHighlight: 'line',
    lineNumbersMinChars: 4,
    padding: { top: 10, bottom: 10 },
    scrollbar: { verticalScrollbarSize: 8, horizontalScrollbarSize: 8, useShadows: false },
    overviewRulerLanes: 0,
    hideCursorInOverviewRuler: true,
    glyphMargin: false,
    folding: true,
    tabSize: 2,
    insertSpaces: true,
    wordWrap: 'off',
    ariaLabel: loadedName.value || '文件编辑器',
  });
  model = editor.getModel();
  changeSub = editor.onDidChangeModelContent(() => {
    if (model) content.value = model.getValue();
  });
  editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS, () => {
    void save();
  });
  editor.setPosition({ lineNumber: 1, column: 1 });
}

watch(
  editorHost,
  () => {
    void nextTick(() => ensureEditor());
  },
  { flush: 'post' },
);

function onOpenUpdate(value: boolean) {
  if (!value) requestClose();
}

function requestClose() {
  if (saving.value) return;
  if (dirty.value) {
    discardPrompt.value = true;
    return;
  }
  emit('update:open', false);
}

function discardAndClose() {
  discardPrompt.value = false;
  emit('update:open', false);
}

async function save() {
  if (!loadedPath.value || saving.value || loading.value || !dirty.value) return;
  saving.value = true;
  saveError.value = '';
  const snapshot = content.value;
  try {
    const result = await api.writeFile(props.nodeId, loadedPath.value, snapshot, mtime.value);
    mtime.value = result.modifiedAt;
    size.value = result.size;
    savedContent.value = snapshot;
    emit('saved');
  } catch (error) {
    saveError.value = error instanceof Error ? error.message : '保存失败';
  } finally {
    saving.value = false;
  }
}

async function download() {
  const target = loadedPath.value || props.file?.path;
  if (!target) return;
  try {
    const ticket = await api.createDownloadTicket(props.nodeId, target);
    const anchor = document.createElement('a');
    anchor.href = ticket.url;
    anchor.rel = 'noopener';
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
  } catch (error) {
    saveError.value = error instanceof Error ? error.message : '下载失败';
  }
}

watch(isDark, () => applyTheme());

onMounted(async () => {
  await nextTick();
  ensureEditor();
  await loadFile();
});

onBeforeUnmount(() => {
  changeSub?.dispose();
  editor?.dispose();
  model?.dispose();
  editor = null;
  model = null;
});
</script>

<template>
  <UModal
    :open="open"
    :ui="{
      content: 'flex h-[86vh] max-h-[860px] w-[94vw] max-w-[1120px] flex-col overflow-hidden p-0',
      header: 'p-0',
      body: 'min-h-0 flex-1 p-0',
      footer: 'border-t border-[var(--app-line)] px-4 py-2.5',
    }"
    @update:open="onOpenUpdate"
  >
    <template #header>
      <div class="flex w-full items-center gap-3 border-b border-[var(--app-line)] py-2.5 pl-4 pr-2">
        <UIcon name="i-lucide-file-code-2" class="size-4 shrink-0 text-[var(--app-accent)]" />
        <div class="min-w-0 flex-1">
          <h2 class="truncate text-[13px] font-semibold leading-5 text-[var(--app-text)]">{{ loadedName || file?.name }}</h2>
          <p class="truncate font-mono text-[10px] leading-4 text-[var(--app-text-3)]">{{ loadedPath || file?.path }}</p>
        </div>
        <UButton color="neutral" variant="ghost" square size="sm" icon="i-lucide-x" aria-label="关闭" :disabled="saving" @click="requestClose" />
      </div>
    </template>

    <template #body>
      <div class="flex h-full min-h-0 flex-col">
        <div
          v-if="discardPrompt"
          class="flex items-center justify-between gap-3 border-b border-[var(--app-line)] bg-[var(--app-warn-soft)] px-4 py-2 text-[12px] text-[var(--app-text)]"
        >
          <span>有未保存的修改</span>
          <div class="flex items-center gap-1.5">
            <UButton color="neutral" variant="ghost" size="xs" @click="discardPrompt = false">继续编辑</UButton>
            <UButton color="error" variant="outline" size="xs" @click="discardAndClose">放弃更改</UButton>
          </div>
        </div>
        <p v-if="saveError" class="border-b border-[var(--app-line)] px-4 py-2 text-[12px] text-[var(--app-danger)]">{{ saveError }}</p>

        <div class="relative min-h-0 flex-1">
          <div v-show="!loading && !loadError" ref="editorHost" class="absolute inset-0" />
          <div v-if="loading" class="absolute inset-0 flex items-center justify-center gap-2 bg-[var(--app-panel)] text-[12px] text-[var(--app-text-3)]">
            <span class="size-3.5 animate-spin rounded-full border border-[var(--app-line-strong)] border-t-[var(--app-accent)]" />
            加载中
          </div>
          <div v-else-if="loadError" class="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-[var(--app-panel)] px-6 text-center">
            <UIcon name="i-lucide-file-warning" class="size-6 text-[var(--app-text-3)]" />
            <p class="max-w-[420px] text-[12.5px] text-[var(--app-text-2)]">{{ loadError }}</p>
            <UButton color="neutral" variant="outline" icon="i-lucide-download" @click="download">下载文件</UButton>
          </div>
        </div>
      </div>
    </template>

    <template #footer>
      <div class="flex w-full items-center gap-3">
        <span v-if="loadedPath" class="font-mono text-[10.5px] text-[var(--app-text-3)]">
          {{ dirty ? '未保存' : '已保存' }} · {{ formatBytes(size) }} · {{ mode }}
        </span>
        <span v-if="loading" class="font-mono text-[10.5px] text-[var(--app-text-3)]">加载中</span>
        <div class="ml-auto flex items-center gap-2">
          <UButton color="neutral" variant="ghost" icon="i-lucide-download" @click="download">下载</UButton>
          <UButton color="primary" icon="i-lucide-save" :loading="saving" :disabled="!dirty || loading || Boolean(loadError)" @click="save">
            保存
          </UButton>
        </div>
      </div>
    </template>
  </UModal>
</template>
