import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { apiJson, loginAsAdmin, startHarness, type TestHarness } from './helpers.js';
import { base32Decode, base32Encode, generateTotpSecret, totpCode, verifyTotp } from '../src/utils/totp.js';

function authHeader(token: string): string {
  return `Bearer ${token}`;
}

async function waitFor<T>(check: () => Promise<T | null | undefined | false>, timeoutMs = 3000): Promise<T> {
  const started = Date.now();
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() - started > timeoutMs) throw new Error('timed out waiting for condition');
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

describe('TOTP utilities', () => {
  it('encodes/decodes base32 and generates valid codes', () => {
    const buffer = Buffer.from('12345678901234567890');
    const encoded = base32Encode(buffer);
    expect(encoded).toBe('GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ');
    expect(base32Decode(encoded).equals(buffer)).toBe(true);

    // RFC 6238 SHA1 test vector truncated to 6 digits.
    expect(totpCode(encoded, 59_000)).toBe('287082');
    expect(verifyTotp(encoded, '287082', 59_000)).toBe(true);
    expect(verifyTotp(encoded, totpCode(encoded, 59_000 + 30_000), 59_000)).toBe(true);
    expect(verifyTotp(encoded, '287083', 59_000)).toBe(false);
    expect(verifyTotp('', '287082', 59_000)).toBe(false);
    expect(generateTotpSecret()).toMatch(/^[A-Z2-7]{32}$/);
  });
});

describe('Phase 4 auth, RBAC, 2FA and audit logs', () => {
  let h: TestHarness;

  beforeEach(async () => {
    h = await startHarness();
  });

  afterEach(async () => {
    await h.close();
  });

  it('enforces roles, manages users with safety guards, supports TOTP login and records audit logs', async () => {
    expect(authHeader('x')).toBe('Bearer x');
    const adminToken = await loginAsAdmin(h.baseUrl);
    const login = async (username: string, password: string, totp?: string) =>
      apiJson<{ token: string; user: Record<string, unknown>; error?: { code: string; message: string } }>(
        h.baseUrl,
        '/api/auth/login',
        { method: 'POST', body: { username, password, ...(totp ? { totp } : {}) } },
      );

    // Failed logins are audited with the attempted username.
    const failed = await login('ghost', 'WrongPass12345');
    expect(failed.status).toBe(401);
    expect(failed.body.error?.code).toBe('invalid_credentials');

    // User creation and validation.
    const weak = await apiJson(h.baseUrl, '/api/users', {
      method: 'POST',
      token: adminToken,
      body: { username: 'operator1', password: 'short', role: 'operator' },
    });
    expect(weak.status).toBe(400);
    const createdOperator = await apiJson<{ user: { id: string; role: string; totpEnabled: boolean } }>(
      h.baseUrl,
      '/api/users',
      { method: 'POST', token: adminToken, body: { username: 'operator1', password: 'OperatorPass123', role: 'operator' } },
    );
    expect(createdOperator.status).toBe(200);
    expect(createdOperator.body.user.role).toBe('operator');
    expect(createdOperator.body.user.totpEnabled).toBe(false);
    const operatorId = createdOperator.body.user.id;

    const createdViewer = await apiJson<{ user: { id: string; role: string } }>(h.baseUrl, '/api/users', {
      method: 'POST',
      token: adminToken,
      body: { username: 'viewer1', password: 'ViewerPass12345', role: 'viewer' },
    });
    expect(createdViewer.status).toBe(200);
    const viewerId = createdViewer.body.user.id;

    const createdAdmin2 = await apiJson<{ user: { id: string; role: string } }>(h.baseUrl, '/api/users', {
      method: 'POST',
      token: adminToken,
      body: { username: 'admin2', password: 'Admin2Pass12345', role: 'admin' },
    });
    expect(createdAdmin2.status).toBe(200);
    const admin2Id = createdAdmin2.body.user.id;

    const duplicate = await apiJson(h.baseUrl, '/api/users', {
      method: 'POST',
      token: adminToken,
      body: { username: 'operator1', password: 'OperatorPass123', role: 'viewer' },
    });
    expect(duplicate.status).toBe(409);
    expect(duplicate.body).toMatchObject({ error: { code: 'user_exists' } });

    const operatorToken = (await login('operator1', 'OperatorPass123')).body.token;
    const viewerToken = (await login('viewer1', 'ViewerPass12345')).body.token;

    // RBAC matrix.
    for (const path of ['/api/users', '/api/audit-logs', '/api/alerts/channels']) {
      expect((await apiJson(h.baseUrl, path, { token: operatorToken })).status).toBe(403);
      expect((await apiJson(h.baseUrl, path, { token: viewerToken })).status).toBe(403);
    }
    expect((await apiJson(h.baseUrl, '/api/nodes', { token: viewerToken })).status).toBe(200);
    expect((await apiJson(h.baseUrl, '/api/alerts/status', { token: operatorToken })).status).toBe(200);
    expect((await apiJson(h.baseUrl, '/api/alerts/rules', { token: viewerToken })).status).toBe(200);

    // Percent-encoded paths must not bypass RBAC: Fastify decodes them for routing, so authorization has
    // to use the canonical route pattern rather than request.url.
    const encodedCreateAdmin = await apiJson(h.baseUrl, '/api/%75sers', {
      method: 'POST',
      token: operatorToken,
      body: { username: 'escalated1', password: 'EscalatedPass123', role: 'admin' },
    });
    expect(encodedCreateAdmin.status).toBe(403);
    expect(encodedCreateAdmin.body).toMatchObject({ error: { code: 'permission_denied' } });
    expect((await login('escalated1', 'EscalatedPass123')).status).toBe(401);

    for (const [method, path, token, body] of [
      ['PATCH', `/%61pi/users/${viewerId}`, operatorToken, { role: 'admin' }],
      ['PATCH', `/api/%75sers/${viewerId}`, operatorToken, { role: 'admin' }],
      ['DELETE', `/api/%75sers/${viewerId}`, operatorToken, undefined],
      ['GET', '/api/%61udit-logs', operatorToken, undefined],
      ['GET', '/api/%61udit-logs', viewerToken, undefined],
      ['GET', '/api/alerts/%63hannels', operatorToken, undefined],
      ['GET', '/api/alerts/%63hannels', viewerToken, undefined],
      ['GET', '/api/%75sers', viewerToken, undefined],
    ] as const) {
      const response = await apiJson(h.baseUrl, path, { method, token, ...(body ? { body } : {}) });
      expect(response.status, `${method} ${path}`).toBe(403);
      expect(response.body).toMatchObject({ error: { code: 'permission_denied' } });
    }
    // The role change must not have landed.
    const usersAfter = await apiJson<{ users: Array<{ id: string; role: string }> }>(h.baseUrl, '/api/users', {
      token: adminToken,
    });
    expect(usersAfter.body.users.find((u) => u.id === viewerId)?.role).toBe('viewer');

    // Encoded routes still resolve for allowed actors (viewer self-service 2FA, admin-only routes for admin).
    const encodedViewer2fa = await apiJson(h.baseUrl, '/api/auth/2fa/%73etup', {
      method: 'POST',
      token: viewerToken,
      body: {},
    });
    expect(encodedViewer2fa.status).toBe(200);
    expect((await apiJson(h.baseUrl, '/api/%61udit-logs', { token: adminToken })).status).toBe(200);
    expect(
      (await apiJson(h.baseUrl, '/api/alerts/%73ilences', {
        method: 'POST',
        token: viewerToken,
        body: { name: 'viewer-encoded', startsAt: Date.now() - 60_000, endsAt: Date.now() + 60_000 },
      })).status,
    ).toBe(403);

    const now = Date.now();
    const silenceBody = { name: 'op-window', startsAt: now - 60_000, endsAt: now + 60_000 };
    const viewerWrite = await apiJson(h.baseUrl, '/api/alerts/silences', {
      method: 'POST',
      token: viewerToken,
      body: silenceBody,
    });
    expect(viewerWrite.status).toBe(403);
    expect(viewerWrite.body).toMatchObject({ error: { code: 'permission_denied' } });

    const operatorSilence = await apiJson<{ silence: { id: string } }>(h.baseUrl, '/api/alerts/silences', {
      method: 'POST',
      token: operatorToken,
      body: silenceBody,
    });
    expect(operatorSilence.status).toBe(200);
    expect(
      (await apiJson(h.baseUrl, '/api/alerts/rules', {
        method: 'POST',
        token: viewerToken,
        body: { name: 'blocked', metric: 'cpuPercent', operator: 'gt', threshold: 10 },
      })).status,
    ).toBe(403);
    expect(
      (await apiJson(h.baseUrl, `/api/alerts/silences/${operatorSilence.body.silence.id}`, {
        method: 'DELETE',
        token: operatorToken,
      })).status,
    ).toBe(200);

    // TOTP setup, login and disable flow for an operator.
    const enableBeforeSetup = await apiJson(h.baseUrl, '/api/auth/2fa/enable', {
      method: 'POST',
      token: operatorToken,
      body: { code: '123456' },
    });
    expect(enableBeforeSetup.status).toBe(400);
    expect(enableBeforeSetup.body).toMatchObject({ error: { code: 'totp_not_setup' } });

    const setup = await apiJson<{ secret: string; otpauthUrl: string; qrDataUrl: string }>(
      h.baseUrl,
      '/api/auth/2fa/setup',
      { method: 'POST', token: operatorToken, body: {} },
    );
    expect(setup.status).toBe(200);
    expect(setup.body.secret).toMatch(/^[A-Z2-7]{32}$/);
    expect(setup.body.otpauthUrl).toContain(`secret=${setup.body.secret}`);
    expect(setup.body.qrDataUrl.startsWith('data:image/png;base64,')).toBe(true);

    const wrongCode = await apiJson(h.baseUrl, '/api/auth/2fa/enable', {
      method: 'POST',
      token: operatorToken,
      body: { code: totpCode(setup.body.secret, Date.now() - 10 * 60_000) },
    });
    expect(wrongCode.status).toBe(400);
    expect(wrongCode.body).toMatchObject({ error: { code: 'invalid_totp' } });

    const goodCode = totpCode(setup.body.secret);
    const enabled = await apiJson<{ user: { totpEnabled: boolean } }>(h.baseUrl, '/api/auth/2fa/enable', {
      method: 'POST',
      token: operatorToken,
      body: { code: goodCode },
    });
    expect(enabled.status).toBe(200);
    expect(enabled.body.user.totpEnabled).toBe(true);
    expect(
      (await apiJson(h.baseUrl, '/api/auth/2fa/setup', { method: 'POST', token: operatorToken, body: {} })).status,
    ).toBe(400);

    const missingTotp = await login('operator1', 'OperatorPass123');
    expect(missingTotp.status).toBe(401);
    expect(missingTotp.body.error?.code).toBe('totp_required');
    const badTotp = await login('operator1', 'OperatorPass123', '000000' === goodCode ? '111111' : '000000');
    expect(badTotp.status).toBe(401);
    expect(badTotp.body.error?.code).toBe('invalid_totp');
    const withTotp = await login('operator1', 'OperatorPass123', totpCode(setup.body.secret));
    expect(withTotp.status).toBe(200);
    expect(withTotp.body.user.totpEnabled).toBe(true);
    const operatorTotpToken = withTotp.body.token;

    const badDisable = await apiJson(h.baseUrl, '/api/auth/2fa/disable', {
      method: 'POST',
      token: operatorTotpToken,
      body: { code: totpCode(setup.body.secret, Date.now() - 10 * 60_000) },
    });
    expect(badDisable.status).toBe(400);
    const disabled = await apiJson<{ user: { totpEnabled: boolean } }>(h.baseUrl, '/api/auth/2fa/disable', {
      method: 'POST',
      token: operatorTotpToken,
      body: { code: totpCode(setup.body.secret) },
    });
    expect(disabled.status).toBe(200);
    expect(disabled.body.user.totpEnabled).toBe(false);
    expect((await login('operator1', 'OperatorPass123')).status).toBe(200);

    // A viewer may still manage their own 2FA.
    expect(
      (await apiJson(h.baseUrl, '/api/auth/2fa/setup', { method: 'POST', token: viewerToken, body: {} })).status,
    ).toBe(200);

    // Admin password reset and TOTP reset.
    const reenabledSetup = await apiJson<{ secret: string }>(h.baseUrl, '/api/auth/2fa/setup', {
      method: 'POST',
      token: operatorTotpToken,
      body: {},
    });
    await apiJson(h.baseUrl, '/api/auth/2fa/enable', {
      method: 'POST',
      token: operatorTotpToken,
      body: { code: totpCode(reenabledSetup.body.secret) },
    });
    const resetUser = await apiJson<{ user: { totpEnabled: boolean } }>(h.baseUrl, `/api/users/${operatorId}`, {
      method: 'PATCH',
      token: adminToken,
      body: { password: 'NewOperatorPass123', resetTotp: true },
    });
    expect(resetUser.status).toBe(200);
    expect(resetUser.body.user.totpEnabled).toBe(false);
    expect((await login('operator1', 'OperatorPass123')).status).toBe(401);
    expect((await login('operator1', 'NewOperatorPass123')).status).toBe(200);
    expect(
      (await apiJson(h.baseUrl, `/api/users/${operatorId}`, { method: 'PATCH', token: adminToken, body: {} })).status,
    ).toBe(400);

    // Role safety guards.
    const adminMe = await apiJson<{ user: { id: string } }>(h.baseUrl, '/api/auth/me', { token: adminToken });
    const adminId = adminMe.body.user.id;
    const changeOwnRole = await apiJson(h.baseUrl, `/api/users/${adminId}`, {
      method: 'PATCH',
      token: adminToken,
      body: { role: 'viewer' },
    });
    expect(changeOwnRole.status).toBe(400);
    expect(changeOwnRole.body).toMatchObject({ error: { code: 'cannot_change_own_role' } });

    // Demote admin2, leaving a single admin. The last admin cannot be demoted or deleted.
    expect(
      (await apiJson(h.baseUrl, `/api/users/${admin2Id}`, { method: 'PATCH', token: adminToken, body: { role: 'operator' } }))
        .status,
    ).toBe(200);
    await expect(h.ctx.authService.updateUser(adminId, { role: 'viewer' }, admin2Id)).rejects.toMatchObject({
      code: 'last_admin',
    });
    const deleteSelf = await apiJson(h.baseUrl, `/api/users/${adminId}`, { method: 'DELETE', token: adminToken });
    expect(deleteSelf.status).toBe(400);
    expect(deleteSelf.body).toMatchObject({ error: { code: 'cannot_delete_self' } });

    // Promote admin2 back, login as admin2 and demote the original admin. Old token immediately loses admin access.
    await apiJson(h.baseUrl, `/api/users/${admin2Id}`, { method: 'PATCH', token: adminToken, body: { role: 'admin' } });
    const admin2Token = (await login('admin2', 'Admin2Pass12345')).body.token;
    const demote = await apiJson<{ user: { role: string } }>(h.baseUrl, `/api/users/${adminId}`, {
      method: 'PATCH',
      token: admin2Token,
      body: { role: 'viewer' },
    });
    expect(demote.status).toBe(200);
    expect(demote.body.user.role).toBe('viewer');
    expect((await apiJson(h.baseUrl, '/api/users', { token: adminToken })).status).toBe(403);
    expect(
      (await apiJson(h.baseUrl, `/api/users/${viewerId}`, { method: 'DELETE', token: adminToken })).status,
    ).toBe(403);
    expect(
      (await apiJson<{ ok: boolean }>(h.baseUrl, `/api/users/${viewerId}`, { method: 'DELETE', token: admin2Token })).status,
    ).toBe(200);
    expect(
      (await apiJson(h.baseUrl, `/api/users/${viewerId}`, { method: 'DELETE', token: admin2Token })).status,
    ).toBe(404);

    // Viewer demoted token cannot create users but can still read.
    expect((await apiJson(h.baseUrl, '/api/alerts/status', { token: adminToken })).status).toBe(200);

    // Audit logs: login successes/failures, user mutations and filters.
    const audit = await waitFor(async () => {
      const response = await apiJson<{ logs: Array<Record<string, unknown>>; total: number }>(
        h.baseUrl,
        '/api/audit-logs?limit=200',
        { token: admin2Token },
      );
      if (response.status !== 200) return null;
      const logs = response.body.logs;
      const hasFailed = logs.some(
        (entry) => entry.action === 'POST /api/auth/login' && entry.username === 'ghost' && entry.statusCode === 401,
      );
      const hasCreateUser = logs.some(
        (entry) =>
          entry.action === 'POST /api/users' &&
          entry.username === 'admin' &&
          entry.method === 'POST' &&
          entry.statusCode === 200,
      );
      const hasDemote = logs.some((entry) => entry.path === `/api/users/${adminId}` && entry.method === 'PATCH');
      return hasFailed && hasCreateUser && hasDemote ? response.body : null;
    });
    expect(audit.total).toBeGreaterThanOrEqual(3);
    const successLogin = audit.logs.find(
      (entry) => entry.action === 'POST /api/auth/login' && entry.username === 'operator1' && entry.statusCode === 200,
    );
    expect(successLogin).toBeTruthy();
    expect(successLogin?.role).toBe('operator');
    expect(typeof successLogin?.createdAt).toBe('number');
    expect(String(successLogin?.ip ?? '').length).toBeGreaterThan(0);

    const filtered = await apiJson<{ logs: Array<Record<string, unknown>>; total: number }>(
      h.baseUrl,
      '/api/audit-logs?method=PATCH&username=admin2',
      { token: admin2Token },
    );
    expect(filtered.status).toBe(200);
    expect(filtered.body.total).toBeGreaterThan(0);
    for (const entry of filtered.body.logs) {
      expect(entry.method).toBe('PATCH');
      expect(entry.username).toBe('admin2');
    }
    const none = await apiJson<{ logs: unknown[]; total: number }>(h.baseUrl, '/api/audit-logs?nodeId=no-such-node', {
      token: admin2Token,
    });
    expect(none.body.total).toBe(0);
    expect(none.body.logs).toEqual([]);
  });
});
