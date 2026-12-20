import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import type {
  CreateRegistrationTokenInput,
  Heartbeat,
  NodeStatus,
  NodeView,
  RegisterPayload,
  SystemInfo,
  UpdateNodeInput,
} from '@xekipanel/protocol';
import { AppError } from '../errors.js';
import type { Database } from '../db/database.js';
import type { NodeMetadataPatch, NodeRepository, NodeRow } from '../db/repositories/nodes.js';
import type {
  RegistrationTokenRepository,
  RegistrationTokenRow,
} from '../db/repositories/registration-tokens.js';

export function sha256Hex(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

function safeEqualHex(a: string, b: string): boolean {
  const left = Buffer.from(a, 'utf8');
  const right = Buffer.from(b, 'utf8');
  return left.length === right.length && timingSafeEqual(left, right);
}

function parseJson<T>(raw: string | null, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export interface IssuedRegistrationToken {
  id: string;
  token: string;
  expiresAt: number;
  record: RegistrationTokenRow;
}

export interface RegisteredNode {
  node: NodeView;
  secret: string;
}

export class NodeService {
  constructor(
    private readonly db: Database,
    private readonly nodes: NodeRepository,
    private readonly tokens: RegistrationTokenRepository,
    private readonly defaultTokenTtlMinutes: number,
  ) {}

  toView(row: NodeRow): NodeView {
    return {
      id: row.id,
      name: row.name,
      hostname: row.hostname,
      group: row.group_name,
      region: row.region,
      tags: parseJson<string[]>(row.tags_json, []),
      status: row.status as NodeStatus,
      agentVersion: row.agent_version,
      lastSeenAt: row.last_seen_at,
      connectedAt: row.connected_at,
      createdAt: row.created_at,
      info: parseJson<SystemInfo | null>(row.system_info_json, null),
    };
  }

  listNodes(): NodeView[] {
    return this.nodes.list().map((row) => this.toView(row));
  }

  getNode(nodeId: string): NodeView {
    const row = this.nodes.findById(nodeId);
    if (!row) throw new AppError(404, 'node_not_found', '节点不存在');
    return this.toView(row);
  }

  getNodeRow(nodeId: string): NodeRow | undefined {
    return this.nodes.findById(nodeId);
  }

  issueRegistrationToken(
    creatorId: string,
    input: CreateRegistrationTokenInput,
    now = Date.now(),
  ): IssuedRegistrationToken {
    const token = randomBytes(32).toString('base64url');
    const ttlMinutes = input.ttlMinutes ?? this.defaultTokenTtlMinutes;
    const record: RegistrationTokenRow = {
      id: randomUUID(),
      token_hash: sha256Hex(token),
      name: input.name,
      group_name: input.group,
      region: input.region,
      tags_json: JSON.stringify(input.tags),
      expires_at: now + ttlMinutes * 60_000,
      used_at: null,
      used_by_node_id: null,
      created_by: creatorId,
      created_at: now,
    };
    this.tokens.insert(record);
    return { id: record.id, token, expiresAt: record.expires_at, record };
  }

  validateRegistrationToken(rawToken: string, now = Date.now()): RegistrationTokenRow | undefined {
    return this.tokens.findUsableByHash(sha256Hex(rawToken), now);
  }

  registerWithToken(tokenId: string, payload: RegisterPayload, now = Date.now()): RegisteredNode {
    const token = this.tokens.findById(tokenId);
    if (!token || token.used_at !== null || token.expires_at <= now) {
      throw new AppError(401, 'invalid_registration_token', '注册令牌无效或已过期');
    }
    const secret = randomBytes(32).toString('base64url');
    const nodeId = randomUUID();
    const tags = parseJson<string[]>(token.tags_json, []);
    const name = (token.name || payload.name || payload.systemInfo.hostname).slice(0, 120);

    const created = this.db.transaction(() => {
      // Conditional update makes the one-time token consumption atomic across concurrent handshakes.
      if (!this.tokens.consume(tokenId, nodeId, now)) {
        throw new AppError(401, 'invalid_registration_token', '注册令牌已被使用或已过期');
      }
      this.nodes.insert({
        id: nodeId,
        name,
        hostname: payload.systemInfo.hostname,
        groupName: token.group_name,
        region: token.region,
        tags,
        secretHash: sha256Hex(secret),
        systemInfo: payload.systemInfo,
        agentVersion: payload.agentVersion,
        now,
      });
      return this.nodes.findById(nodeId);
    });
    if (!created) throw new AppError(500, 'node_create_failed', '节点创建失败');
    return { node: this.toView(created), secret };
  }

  authenticateAgent(nodeId: string, secret: string): NodeRow | null {
    const row = this.nodes.findById(nodeId);
    if (!row) return null;
    return safeEqualHex(row.secret_hash, sha256Hex(secret)) ? row : null;
  }

  markOnline(
    nodeId: string,
    at: number,
    agentVersion: string | null = null,
    info: SystemInfo | null = null,
  ): NodeView {
    this.nodes.markOnline(nodeId, at, agentVersion, info ? JSON.stringify(info) : null);
    return this.getNode(nodeId);
  }

  heartbeat(nodeId: string, payload: Heartbeat, now = Date.now()): NodeView | null {
    const row = this.nodes.findById(nodeId);
    if (!row) return null;
    this.nodes.touch(
      nodeId,
      now,
      payload.agentVersion ?? null,
      payload.systemInfo ? JSON.stringify(payload.systemInfo) : null,
    );
    this.nodes.markOnline(nodeId, row.connected_at ?? now, payload.agentVersion ?? row.agent_version, payload.systemInfo ? JSON.stringify(payload.systemInfo) : null);
    return this.getNode(nodeId);
  }

  markOffline(nodeId: string, at: number): NodeView | null {
    const row = this.nodes.findById(nodeId);
    if (!row) return null;
    this.nodes.markOffline(nodeId, at);
    return this.getNode(nodeId);
  }

  markAllOffline(at: number): void {
    this.nodes.markAllOffline(at);
  }

  updateNode(nodeId: string, input: UpdateNodeInput, now = Date.now()): NodeView {
    const row = this.nodes.findById(nodeId);
    if (!row) throw new AppError(404, 'node_not_found', '节点不存在');
    const patch: NodeMetadataPatch = {};
    if (input.name !== undefined) patch.name = input.name;
    if (input.group !== undefined) patch.groupName = input.group;
    if (input.region !== undefined) patch.region = input.region;
    if (input.tags !== undefined) patch.tags = [...new Set(input.tags)];
    this.nodes.updateMetadata(nodeId, patch, now);
    return this.getNode(nodeId);
  }

  deleteNode(nodeId: string): NodeView {
    const row = this.nodes.findById(nodeId);
    if (!row) throw new AppError(404, 'node_not_found', '节点不存在');
    const view = this.toView(row);
    this.nodes.delete(nodeId);
    return view;
  }
}
