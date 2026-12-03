import { describe, it, expect } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { chainOf, parsePsTable, parseWinTable, readManifest, survivors, treeOf, verdict, TOOLS, type LaunchResult, type Proc } from '../lib/launch-check';

const proc = (pid: number, ppid: number, name: string, cmd = '', start = String(pid)): Proc => ({ pid, ppid, name, cmd, mb: 10, start });

describe('the manifest', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'clawd-manifest-'));
  fs.mkdirSync(path.join(root, '.claude-plugin'));
  const write = (s: object) => fs.writeFileSync(path.join(root, '.claude-plugin', 'plugin.json'), JSON.stringify(s));

  it('is read as the launch command, with ${CLAUDE_PLUGIN_ROOT} expanded', () => {
    write({ version: '2.3.0', mcpServers: { clawdcursor: { command: 'node', args: ['${CLAUDE_PLUGIN_ROOT}/scripts/plugin-mcp.cjs', 'clawdcursor@2.3.0', 'mcp', '--compact'] } } });
    expect(readManifest(root)).toEqual({ command: 'node', args: [`${root}/scripts/plugin-mcp.cjs`, 'clawdcursor@2.3.0', 'mcp', '--compact'], version: '2.3.0' });
  });
  it('keeps a bare npx command as it is', () => {
    write({ version: '2.3.0', mcpServers: { clawdcursor: { command: 'npx', args: ['-y', 'clawdcursor@2.3.0', 'mcp', '--compact'] } } });
    expect(readManifest(root)).toMatchObject({ command: 'npx', args: ['-y', 'clawdcursor@2.3.0', 'mcp', '--compact'] });
  });
  it('refuses a manifest with no clawdcursor server', () => {
    write({ mcpServers: {} });
    expect(() => readManifest(root)).toThrow(/no mcpServers.clawdcursor.command/);
  });
});

describe('the process table', () => {
  it('parses the Windows query output', () => {
    const out = ['50212\t100\tcmd.exe\t4194304\t638000000000000001\tC:\\WINDOWS\\system32\\cmd.exe /d /s /c "npx -y clawdcursor@2.3.0 mcp --compact"', 'junk', '4\t0\tSystem\t0\t0\t'].join('\r\n');
    expect(parseWinTable(out)).toEqual([
      { pid: 50212, ppid: 100, name: 'cmd.exe', mb: 4, start: '638000000000000001', cmd: 'C:\\WINDOWS\\system32\\cmd.exe /d /s /c "npx -y clawdcursor@2.3.0 mcp --compact"' },
      { pid: 4, ppid: 0, name: 'System', mb: 0, start: '0', cmd: '' },
    ]);
  });
  it('parses ps output', () => {
    const out = '  412     1 Sun Nov 29 10:00:00 2026  20480 /usr/local/bin/node /x/cli.js mcp --compact\n';
    expect(parsePsTable(out)).toEqual([{ pid: 412, ppid: 1, start: 'Sun Nov 29 10:00:00 2026', mb: 20, cmd: '/usr/local/bin/node /x/cli.js mcp --compact', name: 'node' }]);
  });
});

describe('the chain', () => {
  const npx = [
    proc(10, 1, 'cmd.exe', 'cmd /d /s /c npx -y clawdcursor@2.3.0 mcp --compact'),
    proc(11, 10, 'node.exe', 'node npx-cli.js -y clawdcursor@2.3.0 mcp --compact'),
    proc(12, 11, 'cmd.exe', 'cmd /d /s /c clawdcursor mcp --compact'),
    proc(13, 12, 'node.exe', 'node cli.js mcp --compact'),
    proc(14, 13, 'powershell.exe', 'powershell -File bridge.ps1'),
    proc(99, 1, 'node.exe', 'node someone-elses.js mcp'),
  ];
  it('is the tree below the spawned process', () => {
    expect(treeOf(npx, 10).map(p => p.pid)).toEqual([10, 11, 12, 13, 14]);
  });
  it('runs from the spawned process down to the node running the server: three wrappers for npx', () => {
    const chain = chainOf(treeOf(npx, 10), 10);
    expect(chain.map(p => p.name)).toEqual(['cmd.exe', 'node.exe', 'cmd.exe', 'node.exe']);
    expect(chain.length - 1).toBe(3);
  });
  it('is the spawned process alone when the launcher loads the server in-process', () => {
    const direct = [proc(20, 1, 'node.exe', 'node plugin-mcp.cjs clawdcursor@2.3.0 mcp --compact'), proc(21, 20, 'powershell.exe')];
    expect(chainOf(treeOf(direct, 20), 20).map(p => p.pid)).toEqual([20]);
  });
});

describe('what survives a close', () => {
  const tracked = [proc(1, 0, 'cmd.exe', '', 'a'), proc(2, 1, 'node.exe', '', 'b')];
  it('matches by pid and creation time', () => {
    expect(survivors(tracked, [proc(2, 1, 'node.exe', '', 'b')]).map(p => p.pid)).toEqual([2]);
  });
  it('never counts a reused pid', () => {
    expect(survivors(tracked, [proc(2, 7, 'chrome.exe', '', 'LATER')])).toEqual([]);
  });
  it('is empty when the table has none of them', () => {
    expect(survivors(tracked, [proc(3, 0, 'x')])).toEqual([]);
  });
});

describe('the verdict', () => {
  const ok: LaunchResult = { tools: TOOLS, chain: [proc(1, 0, 'node.exe')], treeSize: 1, treeMb: 50, survivors: [], stderr: '' };
  it('passes a sound launch', () => expect(verdict(ok)).toEqual([]));
  it('fails when tools are missing', () => expect(verdict({ ...ok, tools: ['system'] })[0]).toMatch(/missing accessibility, window, browser, computer, batch/));
  it('fails on more than one wrapper, naming the chain and the npx fallback', () => {
    const chain = [proc(1, 0, 'cmd.exe'), proc(2, 1, 'node.exe'), proc(3, 2, 'node.exe')];
    expect(verdict({ ...ok, chain })[0]).toMatch(/2 wrapper processes .*cmd\.exe -> node\.exe -> node\.exe.*falls back to npx/);
  });
  it('allows one wrapper', () => expect(verdict({ ...ok, chain: [proc(1, 0, 'sh'), proc(2, 1, 'node')] })).toEqual([]));
  it('fails when anything survives', () => expect(verdict({ ...ok, survivors: [proc(5, 1, 'node.exe')] })[0]).toMatch(/1 process\(es\) survived.*node\.exe 5/));
  it('fails when the server never answered', () => expect(verdict({ ...ok, tools: [], error: 'no tools/list answer within 90 s' })[0]).toMatch(/did not answer/));
});
