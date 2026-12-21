import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { renderInstallScript, renderUninstallScript } from '../src/installer/scripts.js';

const token = 'A'.repeat(32);

function assertPosixSyntax(script: string, label: string): void {
  try {
    execFileSync('sh', ['-n'], { input: script, stdio: ['pipe', 'ignore', 'pipe'] });
  } catch (error) {
    const stderr = (error as { stderr?: Buffer }).stderr?.toString() ?? '';
    throw new Error(`${label} is not valid POSIX sh: ${stderr}`);
  }
}

describe('agent install and uninstall scripts', () => {
  it('renders POSIX sh scripts with both systemd and OpenRC branches', () => {
    const install = renderInstallScript({ masterUrl: 'https://panel.example.com', registrationToken: token });
    const uninstall = renderUninstallScript();

    expect(install.startsWith('#!/bin/sh\n')).toBe(true);
    expect(uninstall.startsWith('#!/bin/sh\n')).toBe(true);
    expect(install).not.toContain('pipefail');
    expect(uninstall).not.toContain('pipefail');

    expect(install).toContain('INIT_SYSTEM="systemd"');
    expect(install).toContain('INIT_SYSTEM="openrc"');
    expect(install).toContain('/etc/systemd/system/xekipanel-agent.service');
    expect(install).toContain('/etc/init.d/xekipanel-agent');
    expect(install).toContain('rc-update add xekipanel-agent default');
    expect(install).toContain('rc-service xekipanel-agent restart');
    expect(install).toContain('supervise-daemon');
    expect(install).toContain('[services]');
    expect(install).not.toContain('REGISTRATION_TOKEN="$$');

    expect(uninstall).toContain('/etc/systemd/system/xekipanel-agent.service');
    expect(uninstall).toContain('/etc/init.d/xekipanel-agent');
    expect(uninstall).toContain('rc-update delete');
    expect(uninstall).toContain('xekipanel-managed:');

    assertPosixSyntax(install, 'install script');
    assertPosixSyntax(uninstall, 'uninstall script');
  });

  it('keeps the standalone uninstaller POSIX-sh compatible', () => {
    const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
    const standalone = readFileSync(path.join(root, 'scripts/uninstall-agent.sh'), 'utf8');
    expect(standalone.startsWith('#!/bin/sh\n')).toBe(true);
    expect(standalone).not.toContain('pipefail');
    expect(standalone).not.toContain('local ');
    expect(standalone).toContain('rc-update delete');
    assertPosixSyntax(standalone, 'standalone uninstaller');
  });
});
