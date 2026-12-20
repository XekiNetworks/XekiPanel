import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { loadMasterConfig } from '../src/config/index.js';

function writeConfig(text: string): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'xekipanel-config-'));
  mkdirSync(path.join(dir, 'config'), { recursive: true });
  const file = path.join(dir, 'config', 'master.toml');
  writeFileSync(file, text);
  return file;
}

describe('loadMasterConfig', () => {
  const originalEnv = process.env.XEKIPANEL_MASTER_JWT_SECRET;

  const originalPublicUrl = process.env.XEKIPANEL_MASTER_PUBLIC_URL;

  afterEach(() => {
    if (originalEnv === undefined) delete process.env.XEKIPANEL_MASTER_JWT_SECRET;
    else process.env.XEKIPANEL_MASTER_JWT_SECRET = originalEnv;
    if (originalPublicUrl === undefined) delete process.env.XEKIPANEL_MASTER_PUBLIC_URL;
    else process.env.XEKIPANEL_MASTER_PUBLIC_URL = originalPublicUrl;
  });

  it('applies defaults when sections are omitted', () => {
    const file = writeConfig('');
    const { config } = loadMasterConfig(file);
    expect(config.server.port).toBe(8080);
    expect(config.server.host).toBe('0.0.0.0');
    expect(config.database.driver).toBe('sqlite');
    expect(config.alerts.enabled).toBe(false);
    expect(config.alerts.evaluation_interval_seconds).toBe(5);
    expect(config.telemetry.rollup_bucket_minutes).toBe(5);
    expect(config.security.login_rate_limit_max).toBe(10);
  });

  it('resolves relative paths against the config directory and normalizes the public URL', () => {
    const file = writeConfig(`
[server]
public_url = "https://panel.example.com/"

[database]
path = "../data/xekipanel.db"

[agent]
binary_dir = "../agent-dist"
`);
    const { config, baseDir } = loadMasterConfig(file);
    expect(config.server.public_url).toBe('https://panel.example.com');
    expect(config.database.path).toBe(path.resolve(baseDir, '../data/xekipanel.db'));
    expect(config.agent.binary_dir).toBe(path.resolve(baseDir, '../agent-dist'));
  });

  it('rejects an invalid port, URL scheme and unknown keys', () => {
    expect(() => loadMasterConfig(writeConfig('[server]\nport = 70000\n'))).toThrow(/Invalid master config/);
    expect(() => loadMasterConfig(writeConfig('[server]\npublic_url = "ftp://panel.example.com"\n'))).toThrow(
      /Invalid master config/,
    );
    expect(() => loadMasterConfig(writeConfig('[unknown]\nvalue = 1\n'))).toThrow(/Invalid master config/);
    expect(() => loadMasterConfig(writeConfig('[telemetry]\nrollup_retention_days = 0\n'))).toThrow(
      /Invalid master config/,
    );
  });

  it('rejects malformed TOML and missing files', () => {
    expect(() => loadMasterConfig(writeConfig('[server\nport ='))).toThrow(/Failed to parse/);
    expect(() => loadMasterConfig('/tmp/xekipanel-does-not-exist-config.toml')).toThrow(/not found/);
  });

  it('allows overriding the JWT secret from the environment', () => {
    const file = writeConfig('');
    const secret = 'x'.repeat(48);
    process.env.XEKIPANEL_MASTER_JWT_SECRET = secret;
    expect(loadMasterConfig(file).config.security.jwt_secret).toBe(secret);

    process.env.XEKIPANEL_MASTER_JWT_SECRET = 'too-short';
    expect(() => loadMasterConfig(file)).toThrow(/at least 32 characters/);
  });

  it('allows overriding the public URL from the environment and validates it', () => {
    const file = writeConfig('[server]\npublic_url = "http://old.example.com"\n');
    process.env.XEKIPANEL_MASTER_PUBLIC_URL = 'https://panel.example.com/';
    expect(loadMasterConfig(file).config.server.public_url).toBe('https://panel.example.com');

    process.env.XEKIPANEL_MASTER_PUBLIC_URL = 'not-a-url';
    expect(() => loadMasterConfig(file)).toThrow(/XEKIPANEL_MASTER_PUBLIC_URL/);
  });
});
