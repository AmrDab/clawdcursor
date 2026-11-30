import { afterAll, describe, expect, it } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { readTable, runLaunch, verdict, TOOLS } from '../lib/launch-check';
import { waitFor } from '../lib/proc';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clawd-launch-test-'));
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

// A fake stdio MCP server: answers initialize and tools/list. With `ignore` it keeps running after stdin ends.
const server = path.join(dir, 'server.js');
fs.writeFileSync(server, `
const tools = ${JSON.stringify(TOOLS)}.map(name => ({ name, inputSchema: { type: 'object' } }));
let buf = '';
process.stdin.on('data', d => {
  buf += d;
  for (let i = buf.indexOf('\\n'); i >= 0; i = buf.indexOf('\\n')) {
    const m = JSON.parse(buf.slice(0, i)); buf = buf.slice(i + 1);
    if (m.method === 'initialize') console.log(JSON.stringify({ jsonrpc: '2.0', id: m.id, result: { protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'fake', version: '1' } } }));
    if (m.method === 'tools/list') console.log(JSON.stringify({ jsonrpc: '2.0', id: m.id, result: { tools } }));
  }
});
if (process.argv.includes('ignore')) setInterval(() => {}, 1000);
else process.stdin.on('end', () => process.exit(0));
`);
// A wrapper: node starting node on the same stdio, the way npx stands in front of a server.
const wrapper = path.join(dir, 'wrapper.js');
fs.writeFileSync(wrapper, "require('child_process').spawn(process.execPath, process.argv.slice(2), { stdio: 'inherit' }).on('exit', c => process.exit(c ?? 0));");

const launch = (extra: string[]) => runLaunch({ command: process.execPath, args: [wrapper, server, 'mcp', ...extra] },
  { home: fs.mkdtempSync(path.join(dir, 'home-')), closeWaitMs: 4000, handshakeMs: 30_000 });
const alive = async (pids: number[]) => (await readTable()).filter(p => pids.includes(p.pid));

describe('the launch check against a fake server behind a wrapper', () => {
  it('counts one wrapper, lists the tools and sees everything exit after the close', async () => {
    const r = await launch([]);
    expect(r.error).toBeUndefined();
    expect(r.tools).toEqual(TOOLS);
    expect(r.chain.map(p => p.name.toLowerCase().replace('.exe', ''))).toEqual(['node', 'node']);
    expect(r.chain.length - 1).toBe(1);
    expect(r.survivors).toEqual([]);
    expect(verdict(r)).toEqual([]);
  });

  it('reports a server that ignores the close as a survivor, then kills it', async () => {
    const r = await launch(['ignore']);
    expect(r.survivors.length).toBeGreaterThan(0);
    expect(verdict(r).join('\n')).toMatch(/survived the close/);
    // A killed process can stay in the table a moment (macOS lists it until it is reaped): it must be gone soon, not at once.
    await waitFor(async () => (await alive(r.survivors.map(p => p.pid))).length === 0, 10_000, 'the killed survivors to leave the table', 250);
  });
});
