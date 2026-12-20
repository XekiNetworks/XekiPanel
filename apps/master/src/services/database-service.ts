import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import {
  DatabaseBackupChunkSchema,
  DatabaseConnectionTestSchema,
  DatabaseListResultSchema,
  DatabaseUserListResultSchema,
  type CreateDockerDatabaseRequest,
  type CreateExternalDatabaseRequest,
  type DatabaseBackup,
  type DatabaseBackupChunk,
  type DatabaseConnectionTest,
  type DatabaseInstanceView,
  type DatabaseListResult,
  type DatabaseUserListResult,
  type CreateDatabaseUserRequest,
  type DropDatabaseUserRequest,
  type SetDatabaseUserPasswordRequest,
} from '@xekipanel/protocol';
import type { DatabaseInstanceRepository, DatabaseInstanceRow } from '../db/repositories/databases.js';
import { AppError, isAppError } from '../errors.js';
import type { AgentGateway } from '../realtime/agent-gateway.js';
import type { NodeService } from './node-service.js';

const InstanceCreatedSchema = z.object({
  containerId: z.string(),
  containerName: z.string(),
  volumeName: z.string(),
  image: z.string(),
});

const BackupInfoSchema = z.object({
  name: z.string(),
  size: z.number().int().nonnegative(),
  createdAt: z.number().int().nonnegative(),
});

const BackupListSchema = z.object({
  items: z.array(BackupInfoSchema),
  supported: z.boolean(),
});

const OkSchema = z.object({ ok: z.literal(true) });

function rowToView(row: DatabaseInstanceRow): DatabaseInstanceView {
  return {
    id: row.id,
    nodeId: row.node_id,
    name: row.name,
    engine: row.engine,
    kind: row.kind,
    host: row.host,
    port: row.port,
    username: row.username,
    database: row.database,
    containerId: row.container_id,
    containerName: row.container_name,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function connectionOf(row: DatabaseInstanceRow) {
  return {
    engine: row.engine,
    host: row.host,
    port: row.port,
    username: row.username,
    password: row.password,
    database: row.database,
  };
}

export class DatabaseService {
  constructor(
    private readonly deps: {
      instances: DatabaseInstanceRepository;
      nodes: NodeService;
      agents: AgentGateway;
    },
  ) {}

  listInstances(nodeId: string): DatabaseInstanceView[] {
    this.deps.nodes.getNode(nodeId);
    return this.deps.instances.listByNode(nodeId).map(rowToView);
  }

  getRow(id: string): DatabaseInstanceRow {
    const row = this.deps.instances.findById(id);
    if (!row) throw new AppError(404, 'not_found', '数据库实例不存在');
    return row;
  }

  private async createRow(row: DatabaseInstanceRow): Promise<DatabaseInstanceView> {
    const duplicate = this.deps.instances.findByNodeAndName(row.node_id, row.name);
    if (duplicate) throw new AppError(409, 'database_name_exists', `该节点已存在同名数据库实例: ${row.name}`);
    this.deps.instances.insert(row);
    return rowToView(row);
  }

  async createDockerInstance(nodeId: string, input: CreateDockerDatabaseRequest): Promise<DatabaseInstanceView> {
    this.deps.nodes.getNode(nodeId);
    const duplicate = this.deps.instances.findByNodeAndName(nodeId, input.name);
    if (duplicate) throw new AppError(409, 'database_name_exists', `该节点已存在同名数据库实例: ${input.name}`);
    const raw = await this.deps.agents.call(
      nodeId,
      'dbms.instances.create',
      { name: input.name, engine: input.engine, port: input.port, password: input.password, image: input.image },
      15 * 60 * 1000,
    );
    const created = InstanceCreatedSchema.safeParse(raw);
    if (!created.success) throw new AppError(502, 'invalid_agent_response', '节点返回了无效的实例创建结果');
    const username = input.engine === 'postgres' ? 'postgres' : input.engine === 'redis' ? '' : 'root';
    const now = Date.now();
    return this.createRow({
      id: randomUUID(),
      node_id: nodeId,
      name: input.name,
      engine: input.engine,
      kind: 'docker',
      host: '127.0.0.1',
      port: input.port,
      username,
      password: input.password,
      database: '',
      container_id: created.data.containerId,
      container_name: created.data.containerName,
      created_at: now,
      updated_at: now,
    });
  }

  async createExternalInstance(nodeId: string, input: CreateExternalDatabaseRequest): Promise<DatabaseInstanceView> {
    this.deps.nodes.getNode(nodeId);
    const now = Date.now();
    return this.createRow({
      id: randomUUID(),
      node_id: nodeId,
      name: input.name,
      engine: input.engine,
      kind: 'external',
      host: input.host,
      port: input.port,
      username: input.username,
      password: input.password ?? '',
      database: input.database ?? '',
      container_id: null,
      container_name: null,
      created_at: now,
      updated_at: now,
    });
  }

  async testInstance(id: string): Promise<DatabaseConnectionTest> {
    const row = this.getRow(id);
    const raw = await this.deps.agents.call(row.node_id, 'dbms.test', { connection: connectionOf(row) }, 30_000);
    const parsed = DatabaseConnectionTestSchema.safeParse(raw);
    if (!parsed.success) throw new AppError(502, 'invalid_agent_response', '节点返回了无效的连接测试结果');
    return parsed.data;
  }

  async instanceAction(id: string, action: 'start' | 'stop' | 'restart'): Promise<{ ok: true }> {
    const row = this.getRow(id);
    if (row.kind !== 'docker' || !row.container_id) throw new AppError(400, 'invalid_action', '仅 Docker 实例支持启停操作');
    const raw = await this.deps.agents.call(row.node_id, `docker.containers.${action}`, { id: row.container_id }, 45_000);
    const parsed = OkSchema.safeParse(raw);
    if (!parsed.success) throw new AppError(502, 'invalid_agent_response', '节点返回了无效的容器操作结果');
    return { ok: true };
  }

  async deleteInstance(id: string, removeVolume: boolean): Promise<void> {
    const row = this.getRow(id);
    if (row.kind === 'docker') {
      if (row.container_id) {
        try {
          await this.deps.agents.call(row.node_id, 'docker.containers.remove', { id: row.container_id, force: true }, 60_000);
        } catch (error) {
          if (!(isAppError(error) && error.code === 'not_found')) throw error;
        }
      }
      if (removeVolume && row.container_name) {
        try {
          await this.deps.agents.call(
            row.node_id,
            'docker.volumes.remove',
            { name: `${row.container_name}-data`, force: true },
            30_000,
          );
        } catch (error) {
          if (!(isAppError(error) && error.code === 'not_found')) throw error;
        }
      }
    }
    this.deps.instances.delete(id);
  }

  async listDatabases(id: string): Promise<DatabaseListResult> {
    const row = this.getRow(id);
    if (row.engine === 'redis') return { items: [], supported: false };
    const raw = await this.deps.agents.call(row.node_id, 'dbms.databases.list', { connection: connectionOf(row) }, 40_000);
    const parsed = DatabaseListResultSchema.safeParse(raw);
    if (!parsed.success) throw new AppError(502, 'invalid_agent_response', '节点返回了无效的数据库列表');
    return parsed.data;
  }

  async createDatabase(id: string, name: string): Promise<{ ok: true }> {
    const row = this.getRow(id);
    await this.deps.agents.call(row.node_id, 'dbms.databases.create', { connection: connectionOf(row), name }, 40_000);
    return { ok: true };
  }

  async dropDatabase(id: string, name: string): Promise<{ ok: true }> {
    const row = this.getRow(id);
    await this.deps.agents.call(row.node_id, 'dbms.databases.drop', { connection: connectionOf(row), name }, 40_000);
    return { ok: true };
  }

  async listUsers(id: string): Promise<DatabaseUserListResult> {
    const row = this.getRow(id);
    if (row.engine === 'redis') return { items: [], supported: false };
    const raw = await this.deps.agents.call(row.node_id, 'dbms.users.list', { connection: connectionOf(row) }, 40_000);
    const parsed = DatabaseUserListResultSchema.safeParse(raw);
    if (!parsed.success) throw new AppError(502, 'invalid_agent_response', '节点返回了无效的用户列表');
    return parsed.data;
  }

  async createUser(id: string, input: CreateDatabaseUserRequest): Promise<{ ok: true }> {
    const row = this.getRow(id);
    await this.deps.agents.call(
      row.node_id,
      'dbms.users.create',
      { connection: connectionOf(row), username: input.username, password: input.password, host: input.host, database: input.database },
      40_000,
    );
    return { ok: true };
  }

  async setUserPassword(id: string, input: SetDatabaseUserPasswordRequest): Promise<{ ok: true }> {
    const row = this.getRow(id);
    await this.deps.agents.call(
      row.node_id,
      'dbms.users.password',
      { connection: connectionOf(row), username: input.username, password: input.password, host: input.host },
      40_000,
    );
    return { ok: true };
  }

  async dropUser(id: string, input: DropDatabaseUserRequest): Promise<{ ok: true }> {
    const row = this.getRow(id);
    await this.deps.agents.call(
      row.node_id,
      'dbms.users.drop',
      { connection: connectionOf(row), username: input.username, host: input.host },
      90_000,
    );
    return { ok: true };
  }

  async listBackups(id: string): Promise<{ items: DatabaseBackup[]; supported: boolean }> {
    const row = this.getRow(id);
    if (row.engine === 'redis') return { items: [], supported: false };
    const raw = await this.deps.agents.call(row.node_id, 'dbms.backups.list', { instanceId: row.id }, 30_000);
    const parsed = BackupListSchema.safeParse(raw);
    if (!parsed.success) throw new AppError(502, 'invalid_agent_response', '节点返回了无效的备份列表');
    return parsed.data;
  }

  async createBackup(id: string, database: string): Promise<DatabaseBackup> {
    const row = this.getRow(id);
    const raw = await this.deps.agents.call(
      row.node_id,
      'dbms.backups.create',
      {
        instanceId: row.id,
        connection: connectionOf(row),
        containerName: row.container_name ?? '',
        database,
      },
      20 * 60 * 1000,
    );
    const parsed = BackupInfoSchema.safeParse(raw);
    if (!parsed.success) throw new AppError(502, 'invalid_agent_response', '节点返回了无效的备份结果');
    return parsed.data;
  }

  async deleteBackup(id: string, name: string): Promise<void> {
    const row = this.getRow(id);
    await this.deps.agents.call(row.node_id, 'dbms.backups.delete', { instanceId: row.id, name }, 30_000);
  }

  async readBackupChunk(id: string, name: string, offset: number, length: number): Promise<DatabaseBackupChunk> {
    const row = this.getRow(id);
    const raw = await this.deps.agents.call(
      row.node_id,
      'dbms.backups.chunk',
      { instanceId: row.id, name, offset, length },
      40_000,
    );
    const parsed = DatabaseBackupChunkSchema.safeParse(raw);
    if (!parsed.success) throw new AppError(502, 'invalid_agent_response', '节点返回了无效的备份数据');
    return parsed.data;
  }
}
