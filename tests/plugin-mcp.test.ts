import { afterEach, describe, expect, it } from 'vitest';
import { createRequire } from 'module';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { dirname, join } from 'path';

const { resolveCli } = createRequire(__filename)('../scripts/plugin-mcp.cjs') as {
  resolveCli: (version: string, env?: NodeJS.ProcessEnv, platform?: string, execPath?: string) => string | null;
};

const temps: string[] = [];
afterEach(() => { for (const d of temps.splice(0)) rmSync(d, { recursive: true, force: true }); });

function temp(): string {
  const d = mkdtempSync(join(tmpdir(), 'plugin-mcp-'));
  temps.push(d);
  return d;
}

/** A package at `root` with the given name and version and a dist/surface/cli.js. Returns the cli path. */
function install(root: string, name: string, version: string): string {
  const cli = join(root, 'dist', 'surface', 'cli.js');
  mkdirSync(dirname(cli), { recursive: true });
  writeFileSync(join(root, 'package.json'), JSON.stringify({ name, version, bin: { clawdcursor: 'dist/surface/cli.js' } }));
  writeFileSync(cli, '');
  return cli;
}

describe('plugin-mcp resolveCli', () => {
  it('finds the exact version in the npx cache', () => {
    const cache = temp();
    const cli = install(join(cache, '_npx', 'abc', 'node_modules', 'clawdcursor'), 'clawdcursor', '2.3.0');
    expect(resolveCli('2.3.0', { PATH: '', npm_config_cache: cache }, 'linux', join(temp(), 'bin', 'node'))).toBe(cli);
  });

  it('finds the global install behind the launcher on PATH (Windows layout)', () => {
    const prefix = temp();
    writeFileSync(join(prefix, 'clawdcursor.cmd'), '');
    const cli = install(join(prefix, 'node_modules', 'clawdcursor'), 'clawdcursor', '2.3.0');
    expect(resolveCli('2.3.0', { PATH: prefix, npm_config_cache: temp() }, 'win32', join(temp(), 'node.exe'))).toBe(cli);
  });

  it('finds the global install next to the node binary', () => {
    const prefix = temp();
    const cli = install(join(prefix, 'lib', 'node_modules', 'clawdcursor'), 'clawdcursor', '2.3.0');
    expect(resolveCli('2.3.0', { PATH: '', npm_config_cache: temp() }, 'linux', join(prefix, 'bin', 'node'))).toBe(cli);
  });

  it('ignores other versions and other package names', () => {
    const cache = temp();
    install(join(cache, '_npx', 'a', 'node_modules', 'clawdcursor'), 'clawdcursor', '2.2.0');
    install(join(cache, '_npx', 'b', 'node_modules', 'clawdcursor'), 'not-clawdcursor', '2.3.0');
    const want = install(join(cache, '_npx', 'c', 'node_modules', 'clawdcursor'), 'clawdcursor', '2.3.0');
    expect(resolveCli('2.3.0', { PATH: '', npm_config_cache: cache }, 'linux', join(temp(), 'bin', 'node'))).toBe(want);
  });

  it('returns null when nothing matches', () => {
    const cache = temp();
    install(join(cache, '_npx', 'a', 'node_modules', 'clawdcursor'), 'clawdcursor', '2.2.0');
    expect(resolveCli('2.3.0', { PATH: '', npm_config_cache: cache }, 'linux', join(temp(), 'bin', 'node'))).toBeNull();
    expect(resolveCli('2.3.0', { PATH: '', npm_config_cache: join(cache, 'missing') }, 'linux', join(temp(), 'bin', 'node'))).toBeNull();
  });
});
