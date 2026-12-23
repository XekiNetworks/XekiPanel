import * as monaco from 'monaco-editor';
import editorWorker from 'monaco-editor/editor/editor.worker.js?worker';
import cssWorker from 'monaco-editor/language/css/css.worker.js?worker';
import htmlWorker from 'monaco-editor/language/html/html.worker.js?worker';
import jsonWorker from 'monaco-editor/language/json/json.worker.js?worker';
import tsWorker from 'monaco-editor/language/typescript/ts.worker.js?worker';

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
    'scrollbarSlider.activeBackground': '#8b9790cc',
    'minimap.background': '#fbfbf9',
  },
});

export { monaco };
