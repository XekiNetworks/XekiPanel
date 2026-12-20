import type { FileArchiveFormat, FileEntry } from '@xekipanel/protocol';
import { archiveStem, dirnameRemotePath, isArchiveName, joinRemotePath } from './remotePath';

export type FileActionType = 'mkdir' | 'newfile' | 'rename' | 'chmod' | 'chown' | 'compress' | 'extract' | 'delete';

export type FileBatchActionType = 'delete' | 'chmod' | 'chown' | 'compress';

export interface FileActionState {
  type: FileActionType;
  entry?: FileEntry;
  format?: FileArchiveFormat;
}

export interface ParsedActionDefaults {
  title: string;
  value: string;
  destination?: string;
  destinationPlaceholder?: string;
}

export function actionDefaults(action: FileActionState, currentPath: string): ParsedActionDefaults {
  const entry = action.entry;
  switch (action.type) {
    case 'mkdir':
      return { title: '新建文件夹', value: '' };
    case 'newfile':
      return { title: '新建文件', value: '' };
    case 'rename':
      return { title: '重命名', value: entry?.name ?? '' };
    case 'chmod':
      return { title: '修改权限', value: entry?.mode ?? '0644' };
    case 'chown':
      return { title: '修改所有者', value: entry?.owner ?? '', destination: entry?.group ?? '' };
    case 'compress': {
      const format = action.format ?? 'tar.gz';
      const suffix = format === 'zip' ? '.zip' : '.tar.gz';
      const destination = entry ? joinRemotePath(dirnameRemotePath(entry.path), `${entry.name}${suffix}`) : '';
      return { title: '压缩', value: format, destination };
    }
    case 'extract': {
      const destination = entry
        ? joinRemotePath(dirnameRemotePath(entry.path), archiveStem(entry.name))
        : currentPath;
      return { title: '解压', value: '', destination };
    }
    case 'delete':
      return { title: '移入回收站', value: '' };
    default:
      return { title: '', value: '' };
  }
}

export function fileIsArchive(entry: FileEntry): boolean {
  return entry.type === 'file' && isArchiveName(entry.name);
}
