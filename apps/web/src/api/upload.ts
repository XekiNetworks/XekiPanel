import type { FileEntry } from '@xekipanel/protocol';
import { ApiError, getStoredToken, notifyUnauthorized } from './http';

export interface UploadOptions {
  nodeId: string;
  file: File;
  path: string;
  overwrite: boolean;
  signal?: AbortSignal;
  onProgress?: (loaded: number, total: number) => void;
}

// XMLHttpRequest is used instead of fetch because only XHR exposes upload progress events.
export function uploadFile(options: UploadOptions): Promise<FileEntry> {
  const { nodeId, file, path, overwrite, signal, onProgress } = options;
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    const query = new URLSearchParams({ path, overwrite: overwrite ? 'true' : 'false' });
    xhr.open('POST', `/api/nodes/${encodeURIComponent(nodeId)}/files/upload?${query.toString()}`);
    xhr.setRequestHeader('Content-Type', 'application/octet-stream');
    const token = getStoredToken();
    if (token) xhr.setRequestHeader('Authorization', `Bearer ${token}`);

    const cleanup = () => signal?.removeEventListener('abort', onAbort);
    const onAbort = () => xhr.abort();
    const fail = (status: number, code: string, message: string) => {
      cleanup();
      reject(new ApiError(status, code, message));
    };

    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable) onProgress?.(event.loaded, event.total);
    };
    xhr.onload = () => {
      let payload: unknown = null;
      try {
        payload = xhr.responseText ? JSON.parse(xhr.responseText) : null;
      } catch {
        payload = null;
      }
      if (xhr.status >= 200 && xhr.status < 300) {
        cleanup();
        resolve((payload as { entry: FileEntry }).entry);
        return;
      }
      if (xhr.status === 401) {
        notifyUnauthorized();
        fail(401, 'unauthorized', '未登录或登录已过期');
        return;
      }
      const error = (payload as { error?: { code?: string; message?: string } } | null)?.error;
      fail(xhr.status, error?.code ?? 'upload_failed', error?.message ?? `上传失败 (${xhr.status})`);
    };
    xhr.onerror = () => fail(0, 'network_error', '上传失败，网络连接中断');
    xhr.onabort = () => fail(0, 'aborted', '上传已取消');
    if (signal) {
      if (signal.aborted) {
        reject(new ApiError(0, 'aborted', '上传已取消'));
        return;
      }
      signal.addEventListener('abort', onAbort, { once: true });
    }
    xhr.send(file);
  });
}
