import { randomBytes } from 'node:crypto';
import bcrypt from 'bcryptjs';
import QRCode from 'qrcode';
import type {
  CreateUserRequest,
  LoginInput,
  TotpSetupResult,
  UpdateUserRequest,
  UserRole,
  UserView,
} from '@xekipanel/protocol';
import { AppError } from '../errors.js';
import type { SettingsRepository } from '../db/repositories/settings.js';
import type { UserRepository, UserRow } from '../db/repositories/users.js';
import { generateTotpSecret, verifyTotp } from '../utils/totp.js';

const USERNAME_PATTERN = /^[A-Za-z0-9_.-]{3,32}$/;
const JWT_SECRET_SETTING = 'security.jwt_secret';
const BCRYPT_ROUNDS = 11;

function toView(row: UserRow): UserView {
  return {
    id: row.id,
    username: row.username,
    role: row.role,
    totpEnabled: row.totp_enabled === 1,
    createdAt: row.created_at,
  };
}

export class AuthService {
  private dummyHash?: Promise<string>;

  constructor(
    private readonly users: UserRepository,
    private readonly settings: SettingsRepository,
    private readonly configuredJwtSecret: string,
  ) {}

  private validateUsername(username: string): string {
    const normalized = username.trim();
    if (!USERNAME_PATTERN.test(normalized)) {
      throw new AppError(400, 'invalid_username', '用户名需为 3–32 位字母、数字、下划线、点或短横线');
    }
    return normalized;
  }

  private validatePassword(password: string): void {
    if (password.length < 10 || password.length > 128) {
      throw new AppError(400, 'weak_password', '密码长度需为 10–128 位');
    }
  }

  private async verifyPassword(username: string, password: string): Promise<UserRow | null> {
    const row = this.users.findByUsername(username);
    if (!row) {
      // Keep unknown-user timing close to a real bcrypt comparison.
      this.dummyHash ??= bcrypt.hash('xekipanel-timing-equalizer', BCRYPT_ROUNDS);
      await bcrypt.compare(password, await this.dummyHash);
      return null;
    }
    const valid = await bcrypt.compare(password, row.password_hash);
    return valid ? row : null;
  }

  async verifyLogin(username: string, password: string): Promise<UserView | null> {
    const row = await this.verifyPassword(username, password);
    return row ? toView(row) : null;
  }

  async login(input: LoginInput): Promise<UserView> {
    const row = await this.verifyPassword(input.username, input.password);
    if (!row) throw new AppError(401, 'invalid_credentials', '用户名或密码错误');
    if (row.totp_enabled === 1) {
      if (!input.totp) throw new AppError(401, 'totp_required', '请输入两步验证码');
      if (!verifyTotp(row.totp_secret, input.totp)) throw new AppError(401, 'invalid_totp', '两步验证码错误');
    }
    return toView(row);
  }

  findUser(id: string): UserView | null {
    const row = this.users.findById(id);
    return row ? toView(row) : null;
  }

  async createAdmin(
    username: string,
    password: string,
    options: { reset?: boolean } = {},
  ): Promise<{ user: UserView; created: boolean }> {
    const normalized = this.validateUsername(username);
    this.validatePassword(password);
    const existing = this.users.findByUsername(normalized);
    if (existing) {
      if (!options.reset) {
        throw new AppError(409, 'user_exists', '管理员已存在，如需重置密码请追加 --reset');
      }
      this.users.updatePassword(existing.id, await bcrypt.hash(password, BCRYPT_ROUNDS));
      return { user: toView({ ...existing }), created: false };
    }
    const row = this.users.create(normalized, await bcrypt.hash(password, BCRYPT_ROUNDS), 'admin');
    return { user: toView(row), created: true };
  }

  listUsers(): UserView[] {
    return this.users.list().map(toView);
  }

  async createUser(input: CreateUserRequest): Promise<UserView> {
    const username = this.validateUsername(input.username);
    this.validatePassword(input.password);
    if (this.users.findByUsername(username)) throw new AppError(409, 'user_exists', '用户名已存在');
    const row = this.users.create(username, await bcrypt.hash(input.password, BCRYPT_ROUNDS), input.role);
    return toView(row);
  }

  async updateUser(id: string, input: UpdateUserRequest, actorId: string): Promise<UserView> {
    const row = this.users.findById(id);
    if (!row) throw new AppError(404, 'not_found', '用户不存在');
    if (input.role && input.role !== row.role) {
      if (id === actorId) throw new AppError(400, 'cannot_change_own_role', '不能修改自己的角色');
      if (row.role === 'admin' && this.users.countAdmins() <= 1) {
        throw new AppError(409, 'last_admin', '至少需要保留一个管理员');
      }
      this.users.updateRole(id, input.role);
      row.role = input.role;
    }
    if (input.password) {
      this.validatePassword(input.password);
      this.users.updatePassword(id, await bcrypt.hash(input.password, BCRYPT_ROUNDS));
    }
    if (input.resetTotp) {
      this.users.updateTotp(id, '', false);
      row.totp_secret = '';
      row.totp_enabled = 0;
    }
    const updated = this.users.findById(id) ?? row;
    return toView(updated);
  }

  deleteUser(id: string, actorId: string): void {
    const row = this.users.findById(id);
    if (!row) throw new AppError(404, 'not_found', '用户不存在');
    if (id === actorId) throw new AppError(400, 'cannot_delete_self', '不能删除当前登录用户');
    if (row.role === 'admin' && this.users.countAdmins() <= 1) {
      throw new AppError(409, 'last_admin', '至少需要保留一个管理员');
    }
    this.users.delete(id);
  }

  async setupTotp(userId: string): Promise<TotpSetupResult> {
    const row = this.users.findById(userId);
    if (!row) throw new AppError(404, 'not_found', '用户不存在');
    if (row.totp_enabled === 1) throw new AppError(400, 'totp_enabled', '两步验证已启用');
    const secret = generateTotpSecret();
    this.users.updateTotp(userId, secret, false);
    const label = encodeURIComponent(`XekiPanel:${row.username}`);
    const otpauthUrl = `otpauth://totp/${label}?secret=${secret}&issuer=XekiPanel&algorithm=SHA1&digits=6&period=30`;
    const qrDataUrl = await QRCode.toDataURL(otpauthUrl, { margin: 1, width: 220, color: { dark: '#101312', light: '#ffffff' } });
    return { secret, otpauthUrl, qrDataUrl };
  }

  enableTotp(userId: string, code: string): void {
    const row = this.users.findById(userId);
    if (!row) throw new AppError(404, 'not_found', '用户不存在');
    if (!row.totp_secret) throw new AppError(400, 'totp_not_setup', '请先生成两步验证密钥');
    if (!verifyTotp(row.totp_secret, code)) throw new AppError(400, 'invalid_totp', '验证码错误');
    this.users.updateTotp(userId, row.totp_secret, true);
  }

  disableTotp(userId: string, code: string): void {
    const row = this.users.findById(userId);
    if (!row) throw new AppError(404, 'not_found', '用户不存在');
    if (row.totp_enabled !== 1) throw new AppError(400, 'totp_not_enabled', '两步验证未启用');
    if (!verifyTotp(row.totp_secret, code)) throw new AppError(400, 'invalid_totp', '验证码错误');
    this.users.updateTotp(userId, '', false);
  }

  getJwtSecret(): string {
    if (this.configuredJwtSecret) return this.configuredJwtSecret;
    const existing = this.settings.get(JWT_SECRET_SETTING);
    if (existing && existing.length >= 32) return existing;
    const generated = randomBytes(48).toString('base64url');
    this.settings.set(JWT_SECRET_SETTING, generated);
    return generated;
  }
}

export type { UserRole };
