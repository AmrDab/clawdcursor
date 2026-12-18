import { describe, it, expect } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { createRequire } from 'module';
import { connectUpstream, startBridge } from '../src/voice/bridge';

const req = createRequire(import.meta.url);
const sdk = (p: string) => JSON.stringify(req.resolve(`@modelcontextprotocol/sdk/${p}`));

/** A tiny real MCP server over stdio: `pid` answers with its pid, `die` ends the process. */
function server(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rt-up-'));
  const file = path.join(dir, 'server.cjs');
  fs.writeFileSync(file, `
const { Server } = require(${sdk('server/index.js')});
const { StdioServerTransport } = require(${sdk('server/stdio.js')});
const { ListToolsRequestSchema, CallToolRequestSchema } = require(${sdk('types.js')});
const s = new Server({ name: 'x', version: '1' }, { capabilities: { tools: {} } });
s.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: [] }));
s.setRequestHandler(CallToolRequestSchema, async q => { if (q.params.name === 'die') process.exit(1); return { content: [{ type: 'text', text: String(process.pid) }] }; });
s.connect(new StdioServerTransport());
`);
  return file;
}
const pidOf = (r: { content: { text?: string }[] }) => Number(r.content[0].text);
const wait = (ms: number) => new Promise(r => setTimeout(r, ms));

describe('the clawdcursor server dying under realtime', () => {
  it('is restarted once; dying again within a minute ends realtime with a message', async () => {
    const up = await connectUpstream({ command: process.execPath, args: [server()], env: {} } as never);
    const restarts: number[] = [];
    const deaths: Error[] = [];
    up.onRestart!(() => restarts.push(1));
    up.onDeath!(e => deaths.push(e));
    const first = pidOf(await up.callTool('pid', {}));
    await up.callTool('die', {}).catch(() => { /* the connection closed under it */ });
    await wait(1500);
    const second = pidOf(await up.callTool('pid', {}));
    expect(second).not.toBe(first);
    expect(restarts).toHaveLength(1);
    expect(deaths).toEqual([]);
    await up.callTool('die', {}).catch(() => { /* gone again */ });
    await wait(1500);
    expect(deaths).toHaveLength(1);
    expect(deaths[0].message).toMatch(/stopped twice within a minute/);
    await up.close().catch(() => undefined);
  }, 30_000);

  it('the server ending while the bridge is closing (it gets Ctrl+C too) is not restarted', async () => {
    const up = await connectUpstream({ command: process.execPath, args: [server()], env: {} } as never);
    const restarts: number[] = [];
    const deaths: Error[] = [];
    up.onRestart!(() => restarts.push(1));
    up.onDeath!(e => deaths.push(e));
    // The window between "the bridge starts closing" and "the upstream is closed" widened, as if the process died first.
    const bridge = await startBridge({ ...up, close: async () => { await wait(1200); await up.close(); } });
    const closing = bridge.close();
    await up.callTool('die', {}).catch(() => { /* the connection closed under it */ });
    await closing;
    await wait(1500);
    expect(restarts).toEqual([]);
    expect(deaths).toEqual([]);
  }, 30_000);

  it('closing it on purpose is not a death', async () => {
    const up = await connectUpstream({ command: process.execPath, args: [server()], env: {} } as never);
    const deaths: Error[] = [];
    up.onDeath!(e => deaths.push(e));
    await up.close();
    await wait(300);
    expect(deaths).toEqual([]);
  }, 15_000);
});
