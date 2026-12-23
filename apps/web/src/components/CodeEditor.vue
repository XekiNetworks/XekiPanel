<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { useTheme } from '@/composables/useTheme';
import { monaco } from '@/utils/monaco';

const props = defineProps<{
  modelValue: string;
  language?: string;
  readOnly?: boolean;
  ariaLabel?: string;
}>();
const emit = defineEmits<{ 'update:modelValue': [value: string]; save: [] }>();

const { isDark } = useTheme();
const host = ref<HTMLDivElement | null>(null);

let editor: monaco.editor.IStandaloneCodeEditor | null = null;
let changeSub: monaco.IDisposable | null = null;
let resizeObserver: ResizeObserver | null = null;
let applyingExternal = false;

function themeName(): string {
  return isDark.value ? 'xekipanel-dark' : 'xekipanel-light';
}

function createEditor() {
  const container = host.value;
  if (!container || editor) return;
  editor = monaco.editor.create(container, {
    value: props.modelValue,
    language: props.language ?? 'plaintext',
    theme: themeName(),
    readOnly: props.readOnly ?? false,
    automaticLayout: false,
    fontFamily: '"JetBrains Mono Variable", "JetBrains Mono", ui-monospace, monospace',
    fontSize: 12.5,
    lineHeight: 20,
    minimap: { enabled: false },
    scrollBeyondLastLine: false,
    smoothScrolling: true,
    cursorBlinking: 'smooth',
    renderLineHighlight: 'line',
    lineNumbersMinChars: 4,
    padding: { top: 10, bottom: 10 },
    scrollbar: { verticalScrollbarSize: 8, horizontalScrollbarSize: 8, useShadows: false },
    overviewRulerLanes: 0,
    hideCursorInOverviewRuler: true,
    glyphMargin: false,
    folding: true,
    tabSize: 4,
    insertSpaces: true,
    wordWrap: 'off',
    ariaLabel: props.ariaLabel ?? '代码编辑器',
  });
  changeSub = editor.onDidChangeModelContent(() => {
    if (applyingExternal || !editor) return;
    emit('update:modelValue', editor.getValue());
  });
  editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS, () => {
    emit('save');
  });
  if (typeof ResizeObserver !== 'undefined') {
    resizeObserver = new ResizeObserver(() => {
      editor?.layout();
    });
    resizeObserver.observe(container);
  }
  editor.layout();
}

function disposeEditor() {
  resizeObserver?.disconnect();
  resizeObserver = null;
  changeSub?.dispose();
  changeSub = null;
  editor?.dispose();
  editor = null;
}

onMounted(createEditor);

onBeforeUnmount(disposeEditor);

watch(
  () => props.modelValue,
  (value) => {
    if (!editor || editor.getValue() === value) return;
    applyingExternal = true;
    editor.setValue(value);
    editor.setPosition({ lineNumber: 1, column: 1 });
    editor.revealLine(1);
    applyingExternal = false;
  },
);

watch(
  () => props.language,
  (language) => {
    const model = editor?.getModel();
    if (model) monaco.editor.setModelLanguage(model, language ?? 'plaintext');
  },
);

watch(
  () => props.readOnly,
  (readOnly) => {
    editor?.updateOptions({ readOnly: readOnly ?? false });
  },
);

watch(isDark, () => {
  monaco.editor.setTheme(themeName());
});

defineExpose({
  focus() {
    editor?.focus();
  },
  layout() {
    editor?.layout();
  },
});
</script>

<template>
  <div ref="host" class="absolute inset-0" />
</template>
