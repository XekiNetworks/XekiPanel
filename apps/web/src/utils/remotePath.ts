import type { FileEntry } from '@xekipanel/protocol';

export function joinRemotePath(base: string, name: string): string {
  if (base === '/') return `/${name}`;
  return `${base.replace(/\/+$/, '')}/${name}`;
}

export function basenameRemotePath(value: string): string {
  const trimmed = value.replace(/\/+$/, '');
  if (!trimmed) return '/';
  const index = trimmed.lastIndexOf('/');
  return index < 0 ? trimmed : trimmed.slice(index + 1) || '/';
}

export function dirnameRemotePath(value: string): string {
  const trimmed = value.replace(/\/+$/, '');
  if (!trimmed) return '/';
  const index = trimmed.lastIndexOf('/');
  if (index <= 0) return '/';
  return trimmed.slice(0, index);
}

export interface PathCrumb {
  name: string;
  path: string;
}

export function pathBreadcrumbs(root: string, current: string): PathCrumb[] {
  const cleanRoot = root === '/' ? '/' : root.replace(/\/+$/, '');
  if (current === cleanRoot) {
    return [{ name: cleanRoot === '/' ? '/' : basenameRemotePath(cleanRoot), path: cleanRoot }];
  }
  const crumbs: PathCrumb[] = [{ name: cleanRoot === '/' ? '/' : basenameRemotePath(cleanRoot), path: cleanRoot }];
  const relative = current.startsWith(cleanRoot === '/' ? '/' : `${cleanRoot}/`)
    ? current.slice(cleanRoot === '/' ? 1 : cleanRoot.length + 1)
    : current;
  let built = cleanRoot;
  for (const segment of relative.split('/').filter(Boolean)) {
    built = joinRemotePath(built, segment);
    crumbs.push({ name: segment, path: built });
  }
  return crumbs;
}

export function rootEntry(root: string): FileEntry {
  return {
    name: root === '/' ? '/' : basenameRemotePath(root),
    path: root,
    type: 'dir',
    size: 0,
    mode: '0755',
    owner: '',
    group: '',
    uid: 0,
    gid: 0,
    modifiedAt: 0,
    target: null,
  };
}

const ARCHIVE_SUFFIXES = ['.tar.gz', '.tgz', '.zip'];

export function archiveSuffix(name: string): string | null {
  const lower = name.toLowerCase();
  return ARCHIVE_SUFFIXES.find((suffix) => lower.endsWith(suffix)) ?? null;
}

export function archiveStem(name: string): string {
  const suffix = archiveSuffix(name);
  return suffix ? name.slice(0, -suffix.length) : name;
}

export function isArchiveName(name: string): boolean {
  return archiveSuffix(name) !== null;
}
