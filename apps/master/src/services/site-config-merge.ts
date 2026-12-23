import { createHash } from 'node:crypto';
import { diffArrays } from 'diff';

interface Hunk {
  start: number;
  end: number;
  lines: string[];
}

export interface ConfigMergeResult {
  ok: boolean;
  content: string | null;
  conflicts: number;
}

function splitLines(text: string): string[] {
  return text.split('\n');
}

function diffHunks(base: string[], next: string[]): Hunk[] {
  const hunks: Hunk[] = [];
  let index = 0;
  let start = -1;
  let added: string[] = [];

  const flush = () => {
    if (start < 0) return;
    hunks.push({ start, end: index, lines: added });
    start = -1;
    added = [];
  };

  for (const part of diffArrays(base, next)) {
    if (part.added) {
      if (start < 0) start = index;
      added.push(...part.value);
    } else if (part.removed) {
      if (start < 0) start = index;
      index += part.value.length;
    } else {
      flush();
      index += part.value.length;
    }
  }
  flush();
  return hunks;
}

function sameLines(a: string[], b: string[]): boolean {
  return a.length === b.length && a.every((line, index) => line === b[index]);
}

function hunksConflict(a: Hunk, b: Hunk): boolean {
  const aInsert = a.start === a.end;
  const bInsert = b.start === b.end;
  if (aInsert && bInsert) return a.start === b.start && !sameLines(a.lines, b.lines);
  if (aInsert) return a.start > b.start && a.start < b.end;
  if (bInsert) return b.start > a.start && b.start < a.end;
  return a.start < b.end && b.start < a.end;
}

function alreadyHandled(hunk: Hunk, handled: Hunk[]): boolean {
  return handled.some(
    (item) =>
      item.start === hunk.start &&
      item.end === hunk.end &&
      sameLines(item.lines, hunk.lines),
  );
}

/**
 * Line based three-way merge. Changes made only on one side are kept; edits that
 * touch the same generated region produce a conflict instead of silently winning.
 */
export function mergeSiteConfig(baseText: string, customText: string, generatedText: string): ConfigMergeResult {
  if (customText === baseText) return { ok: true, content: generatedText, conflicts: 0 };
  if (generatedText === baseText) return { ok: true, content: customText, conflicts: 0 };

  const base = splitLines(baseText);
  const custom = splitLines(customText);
  const generated = splitLines(generatedText);
  const customHunks = diffHunks(base, custom);
  const generatedHunks = diffHunks(base, generated);

  let conflicts = 0;
  for (const customHunk of customHunks) {
    for (const generatedHunk of generatedHunks) {
      const identical =
        customHunk.start === generatedHunk.start &&
        customHunk.end === generatedHunk.end &&
        sameLines(customHunk.lines, generatedHunk.lines);
      if (identical) continue;
      if (hunksConflict(customHunk, generatedHunk)) conflicts += 1;
    }
  }
  if (conflicts > 0) return { ok: false, content: null, conflicts };

  const combined: Hunk[] = [];
  for (const hunk of [...generatedHunks, ...customHunks]) {
    if (!alreadyHandled(hunk, combined)) combined.push(hunk);
  }
  combined.sort((a, b) => {
    if (a.start !== b.start) return a.start - b.start;
    const aInsert = a.start === a.end ? 0 : 1;
    const bInsert = b.start === b.end ? 0 : 1;
    if (aInsert !== bInsert) return aInsert - bInsert;
    return a.end - b.end;
  });

  const output: string[] = [];
  let cursor = 0;
  for (const hunk of combined) {
    if (hunk.start < cursor) return { ok: false, content: null, conflicts: 1 };
    if (hunk.start > cursor) output.push(...base.slice(cursor, hunk.start));
    output.push(...hunk.lines);
    cursor = Math.max(cursor, hunk.end);
  }
  if (cursor < base.length) output.push(...base.slice(cursor));
  return { ok: true, content: output.join('\n'), conflicts: 0 };
}

export function configHash(content: string): string {
  return createHash('sha256').update(content, 'utf8').digest('hex');
}

export function validateConfigContent(content: string): string | null {
  if (typeof content !== 'string') return '配置内容无效';
  if (content.includes('\0')) return '配置内容不能包含 NUL 字符';
  if (content.trim().length === 0) return '配置内容不能为空';
  if (Buffer.byteLength(content, 'utf8') > 256 * 1024) return '配置内容不能超过 256 KiB';
  return null;
}
