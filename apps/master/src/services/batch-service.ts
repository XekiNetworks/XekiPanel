import { randomUUID } from 'node:crypto';
import { TaskRunResultSchema, type BatchDistributeRequest, type BatchExecuteRequest, type BatchExecuteResult, type BatchNodeResult } from '@xekipanel/protocol';
import { AppError, isAppError } from '../errors.js';
import type { AgentGateway } from '../realtime/agent-gateway.js';
import type { NodeService } from './node-service.js';

const UPLOAD_CHUNK_SIZE = 256 * 1024;

function errorText(error: unknown, fallback: string): string {
  if (isAppError(error)) return error.message;
  return error instanceof Error ? error.message : fallback;
}

function joinedPath(dir: string, filename: string): string {
  const base = dir.replace(/\/+$/, '');
  return base === '' ? `/${filename}` : `${base}/${filename}`;
}

export class BatchService {
  constructor(
    private readonly deps: {
      nodes: NodeService;
      agents: AgentGateway;
    },
  ) {}

  private uniqueNodeIds(nodeIds: string[]): string[] {
    const unique = [...new Set(nodeIds)];
    if (unique.length === 0) throw new AppError(400, 'invalid_params', '请选择至少一个节点');
    for (const nodeId of unique) this.deps.nodes.getNode(nodeId);
    return unique;
  }

  async execute(input: BatchExecuteRequest): Promise<BatchExecuteResult> {
    const nodeIds = this.uniqueNodeIds(input.nodeIds);
    const timeoutSeconds = input.timeoutSeconds ?? 60;
    const results = await Promise.all(
      nodeIds.map(async (nodeId): Promise<BatchNodeResult> => {
        const node = this.deps.nodes.getNode(nodeId);
        const started = Date.now();
        try {
          const raw = await this.deps.agents.call(
            nodeId,
            'tasks.run',
            { kind: 'shell', script: input.script, url: '', timeoutSeconds },
            (timeoutSeconds + 20) * 1000,
          );
          const parsed = TaskRunResultSchema.safeParse(raw);
          if (!parsed.success) {
            return { nodeId, nodeName: node.name, ok: false, exitCode: null, durationMs: Date.now() - started, output: '', error: '节点返回了无效的执行结果' };
          }
          const value = parsed.data;
          const ok = !value.timedOut && value.exitCode === 0;
          return {
            nodeId,
            nodeName: node.name,
            ok,
            exitCode: value.exitCode,
            durationMs: value.durationMs,
            output: value.output,
            error: value.timedOut ? '执行超时' : ok ? '' : `退出码 ${value.exitCode}`,
          };
        } catch (error) {
          return {
            nodeId,
            nodeName: node.name,
            ok: false,
            exitCode: null,
            durationMs: Date.now() - started,
            output: '',
            error: errorText(error, '执行失败'),
          };
        }
      }),
    );
    return { results };
  }

  async distribute(input: BatchDistributeRequest): Promise<BatchExecuteResult> {
    const nodeIds = this.uniqueNodeIds(input.nodeIds);
    let content: Buffer;
    try {
      content = Buffer.from(input.contentBase64, 'base64');
    } catch {
      throw new AppError(400, 'invalid_params', '文件内容编码无效');
    }
    if (content.length === 0) throw new AppError(400, 'invalid_params', '文件内容不能为空');
    if (content.length > 5 * 1024 * 1024) throw new AppError(400, 'invalid_params', '分发文件不能超过 5MB');
    const targetPath = joinedPath(input.targetDir, input.filename);
    const results = await Promise.all(
      nodeIds.map(async (nodeId): Promise<BatchNodeResult> => {
        const node = this.deps.nodes.getNode(nodeId);
        const started = Date.now();
        const uploadId = randomUUID();
        try {
          await this.deps.agents.call(nodeId, 'files.upload.begin', { uploadId, path: targetPath, overwrite: input.overwrite }, 30_000);
          for (let offset = 0; offset < content.length; offset += UPLOAD_CHUNK_SIZE) {
            const piece = content.subarray(offset, Math.min(content.length, offset + UPLOAD_CHUNK_SIZE));
            await this.deps.agents.call(
              nodeId,
              'files.upload.chunk',
              { uploadId, offset, data: piece.toString('base64') },
              30_000,
            );
          }
          await this.deps.agents.call(nodeId, 'files.upload.finish', { uploadId }, 30_000);
          return {
            nodeId,
            nodeName: node.name,
            ok: true,
            exitCode: 0,
            durationMs: Date.now() - started,
            output: `已写入 ${targetPath}`,
            error: '',
          };
        } catch (error) {
          await this.deps.agents.call(nodeId, 'files.upload.abort', { uploadId }, 10_000).catch(() => undefined);
          return {
            nodeId,
            nodeName: node.name,
            ok: false,
            exitCode: null,
            durationMs: Date.now() - started,
            output: '',
            error: errorText(error, '分发失败'),
          };
        }
      }),
    );
    return { results };
  }
}
