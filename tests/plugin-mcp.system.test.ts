import { afterAll, describe, expect, it } from 'vitest';
import { spawn } from 'child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { dirname, join } from 'path';

const SCRIPT = join(__dirname, '..', 'scripts', 'plugin-mcp.cjs');
const cache = mkdtempSync(join(tmpdir(), 'plugin-mcp-e2e-'));
afterAll(() => rmSync(cache, { recursive: true, force: true }));

describe('plugin-mcp launcher', () => {
  it('runs the installed cli in its own process, with the user args only', async () => {
    const root = join(cache, '_npx', 'x', 'node_modules', 'clawdcursor');
    const cli = join(root, 'dist', 'surface', 'cli.js');
    mkdirSync(dirname(cli), { recursive: true });
    writeFileSync(join(root, 'package.json'), JSON.stringify({ name: 'clawdcursor', version: '9.9.9', bin: { clawdcursor: 'dist/surface/cli.js' } }));
    writeFileSync(cli, 'process.stdout.write(JSON.stringify({ pid: process.pid, argv: process.argv.slice(2) }));');

    // PATH holds only node's own folder, so no real global clawdcursor can answer for 9.9.9.
    // Env names are case-insensitive on Windows, so drop any PATH / npm cache variable whatever its case.
    const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(path|npm_config_cache)$/i.test(k)));
    env.PATH = dirname(process.execPath);
    env.npm_config_cache = cache;
    const child = spawn(process.execPath, [SCRIPT, 'clawdcursor@9.9.9', 'mcp', '--compact'], { env, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    child.stdout.on('data', d => { out += d; });
    await new Promise(resolve => child.on('close', resolve));

    const got = JSON.parse(out) as { pid: number; argv: string[] };
    expect(got.pid).toBe(child.pid);
    expect(got.argv).toEqual(['mcp', '--compact']);
  });
});
