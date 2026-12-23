import { describe, expect, it } from 'vitest';
import { configHash, mergeSiteConfig, validateConfigContent } from '../src/services/site-config-merge.js';

const BASE = `server {
    listen 80;
    server_name example.com;
    location / {
        proxy_pass http://127.0.0.1:8000;
    }
}
`;

describe('site config three-way merge', () => {
  it('keeps custom edits when the generated template changes another region', () => {
    const custom = BASE.replace('listen 80;', 'listen 8080;').replace(
      '    }\n}',
      '    }\n    # keep custom comment\n}',
    );
    const generated = BASE.replace('http://127.0.0.1:8000', 'http://127.0.0.1:9000');
    const result = mergeSiteConfig(BASE, custom, generated);
    expect(result.ok).toBe(true);
    expect(result.content).toContain('listen 8080;');
    expect(result.content).toContain('proxy_pass http://127.0.0.1:9000;');
    expect(result.content).toContain('# keep custom comment');
  });

  it('reports a conflict when both sides change the same generated line', () => {
    const custom = BASE.replace('http://127.0.0.1:8000', 'http://127.0.0.1:7000');
    const generated = BASE.replace('http://127.0.0.1:8000', 'http://127.0.0.1:9000');
    const result = mergeSiteConfig(BASE, custom, generated);
    expect(result.ok).toBe(false);
    expect(result.content).toBeNull();
    expect(result.conflicts).toBeGreaterThan(0);
  });

  it('keeps both identical edits without marking a conflict', () => {
    const generated = BASE.replace('listen 80;', 'listen 8080;');
    const result = mergeSiteConfig(BASE, generated, generated);
    expect(result.ok).toBe(true);
    expect(result.content).toBe(generated);
  });

  it('merges insertions at the start and end cleanly', () => {
    const custom = `# custom header\n${BASE}# custom footer\n`;
    const generated = BASE.replace('server_name example.com;', 'server_name example.com www.example.com;');
    const result = mergeSiteConfig(BASE, custom, generated);
    expect(result.ok).toBe(true);
    expect(result.content?.startsWith('# custom header\n')).toBe(true);
    expect(result.content).toContain('server_name example.com www.example.com;');
    expect(result.content?.endsWith('# custom footer\n')).toBe(true);
  });

  it('hashes and validates config text', () => {
    expect(configHash('abc')).toHaveLength(64);
    expect(validateConfigContent('server {}')).toBeNull();
    expect(validateConfigContent('   \n')).toContain('不能为空');
    expect(validateConfigContent('a\0b')).toContain('NUL');
    expect(validateConfigContent('a'.repeat(256 * 1024 + 1))).toContain('256 KiB');
  });
});
