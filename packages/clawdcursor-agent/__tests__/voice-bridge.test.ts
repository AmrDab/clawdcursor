import { describe, it, expect, afterEach } from 'vitest';
import * as http from 'http';
import { STOPPED_CALL, disallowedMethod, sameToken, startBridge, type Bridge, type ToolResult, type Upstream } from '../src/voice/bridge';

class FakeUpstream implements Upstream {
  instructions = 'use names first';
  calls: [string, Record<string, unknown>][] = [];
  closed = false;
  next: ToolResult = { content: [{ type: 'text', text: 'Invoked (read back ✓) "OK"' }] };
  async listTools() { return { tools: [{ name: 'accessibility', description: 'a', inputSchema: { type: 'object', properties: {} } }] }; }
  async callTool(name: string, args: Record<string, unknown>) { this.calls.push([name, args]); return this.next; }
  async close() { this.closed = true; }
}

let bridge: Bridge | null = null;
afterEach(async () => { await bridge?.close(); bridge = null; });

/** A raw JSON-RPC post, with control of the Host header (fetch will not allow it). */
function post(b: Bridge, body: unknown, o: { token?: string | null; host?: string; method?: string; path?: string } = {}): Promise<{ status: number; json: any }> {
  const u = new URL(b.url);
  return new Promise((resolve, reject) => {
    const headers: Record<string, string> = { 'content-type': 'application/json', accept: 'application/json, text/event-stream', host: o.host ?? `127.0.0.1:${u.port}` };
    if (o.token !== null) headers.authorization = `Bearer ${o.token ?? b.token}`;
    const req = http.request({ host: '127.0.0.1', port: Number(u.port), path: o.path ?? '/mcp', method: o.method ?? 'POST', headers }, res => {
      let data = '';
      res.on('data', d => { data += d; });
      res.on('end', () => { let json: any = null; try { json = JSON.parse(data); } catch { /* empty */ } resolve({ status: res.statusCode ?? 0, json }); });
    });
    req.on('error', reject);
    req.end(o.method && o.method !== 'POST' ? undefined : JSON.stringify(body));
  });
}
const rpc = (method: string, params: unknown = {}, id = 1) => ({ jsonrpc: '2.0', id, method, params });
const init = rpc('initialize', { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 't', version: '1' } });

describe('the bridge', () => {
  it('listens on 127.0.0.1 with a random port and a random token', async () => {
    const a = await startBridge(new FakeUpstream());
    const b = await startBridge(new FakeUpstream());
    try {
      expect(a.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/mcp$/);
      expect(a.url).not.toBe(b.url);
      expect(a.token).toMatch(/^[0-9a-f]{64}$/);
      expect(a.token).not.toBe(b.token);
    } finally { await a.close(); await b.close(); }
  });

  it('initialize carries the server instructions', async () => {
    bridge = await startBridge(new FakeUpstream());
    const r = await post(bridge, init);
    expect(r.status).toBe(200);
    expect(r.json.result.instructions).toBe('use names first');
  });

  it('forwards tools/list', async () => {
    bridge = await startBridge(new FakeUpstream());
    const r = await post(bridge, rpc('tools/list'));
    expect(r.json.result.tools.map((t: { name: string }) => t.name)).toEqual(['accessibility']);
  });

  it('forwards tools/call, with the arguments, and appends the certainty line', async () => {
    const up = new FakeUpstream();
    bridge = await startBridge(up);
    const r = await post(bridge, rpc('tools/call', { name: 'accessibility', arguments: { action: 'invoke', name: 'OK' } }));
    expect(up.calls).toEqual([['accessibility', { action: 'invoke', name: 'OK' }]]);
    const texts = r.json.result.content.map((c: { text: string }) => c.text);
    expect(texts).toEqual(['Invoked (read back ✓) "OK"', 'certainty: 95% (read back)']);
    expect(bridge.certainty.value()).toBe(95);
  });

  it('an error from clawdcursor stays an error and scores 0', async () => {
    const up = new FakeUpstream();
    up.next = { content: [{ type: 'text', text: 'nope' }], isError: true };
    bridge = await startBridge(up);
    const r = await post(bridge, rpc('tools/call', { name: 'accessibility', arguments: { action: 'invoke' } }));
    expect(r.json.result.isError).toBe(true);
    expect(r.json.result.content.at(-1).text).toBe('certainty: 0% (failed)');
  });

  it('a throwing upstream is an error result, not a crash', async () => {
    const up = new FakeUpstream();
    up.callTool = async () => { throw new Error('server gone'); };
    bridge = await startBridge(up);
    const r = await post(bridge, rpc('tools/call', { name: 'window', arguments: { action: 'focus' } }));
    expect(r.json.result.isError).toBe(true);
    expect(r.json.result.content[0].text).toMatch(/server gone/);
  });

  it('without the token, or with a wrong one: 401, and nothing reaches clawdcursor', async () => {
    const up = new FakeUpstream();
    bridge = await startBridge(up);
    const call = rpc('tools/call', { name: 'computer', arguments: { action: 'click' } });
    expect((await post(bridge, call, { token: null })).status).toBe(401);
    expect((await post(bridge, call, { token: 'x'.repeat(64) })).status).toBe(401);
    expect((await post(bridge, call, { token: 'short' })).status).toBe(401);
    expect(up.calls).toEqual([]);
  });

  it('a Host that is not this server on a local name: 403', async () => {
    const up = new FakeUpstream();
    bridge = await startBridge(up);
    const call = rpc('tools/call', { name: 'computer', arguments: { action: 'click' } });
    expect((await post(bridge, call, { host: 'evil.example:80' })).status).toBe(403);
    expect((await post(bridge, call, { host: '127.0.0.1:1' })).status).toBe(403);
    expect(up.calls).toEqual([]);
    const port = new URL(bridge.url).port;
    expect((await post(bridge, rpc('tools/list'), { host: `localhost:${port}` })).status).toBe(200);
  });

  it('only POST on /mcp', async () => {
    bridge = await startBridge(new FakeUpstream());
    expect((await post(bridge, {}, { method: 'GET' })).status).toBe(405);
    expect((await post(bridge, {}, { method: 'DELETE' })).status).toBe(405);
    expect((await post(bridge, rpc('tools/list'), { path: '/other' })).status).toBe(404);
  });

  it('a body that is not JSON: 400', async () => {
    bridge = await startBridge(new FakeUpstream());
    const u = new URL(bridge.url);
    const status = await new Promise<number>(resolve => {
      const req = http.request({ host: '127.0.0.1', port: Number(u.port), path: '/mcp', method: 'POST', headers: { host: `127.0.0.1:${u.port}`, authorization: `Bearer ${bridge!.token}` } }, res => { res.resume(); resolve(res.statusCode ?? 0); });
      req.end('not json');
    });
    expect(status).toBe(400);
  });
});

describe('the instant runner\'s way in', () => {
  it('calls the same server, scores it, and says ok', async () => {
    const up = new FakeUpstream();
    up.next = { content: [{ type: 'text', text: 'Opened "paint" (pid=1, window="Untitled - Paint")' }] };
    bridge = await startBridge(up);
    const r = await bridge.caller.call('window', { action: 'open_app', name: 'paint' });
    expect(r.ok).toBe(true);
    expect(up.calls).toEqual([['window', { action: 'open_app', name: 'paint' }]]);
    expect(bridge.certainty.value()).toBe(90);
  });
  it('an error or a refusal is not ok, with the text', async () => {
    const up = new FakeUpstream();
    up.next = { content: [{ type: 'text', text: 'No matching window found.' }], isError: true };
    bridge = await startBridge(up);
    expect(await bridge.caller.call('window', { action: 'focus' })).toMatchObject({ ok: false });
    up.next = { content: [{ type: 'text', text: 'FENCED: no\n[refused · FENCED]' }] };
    expect((await bridge.caller.call('window', { action: 'focus' })).ok).toBe(false);
  });
  it('the agent and the instant runner share one certainty', async () => {
    bridge = await startBridge(new FakeUpstream());
    await post(bridge, rpc('tools/call', { name: 'computer', arguments: { action: 'click' } }));
    await bridge.caller.call('accessibility', { action: 'invoke' });
    expect(bridge.certainty.value()).toBe(40);
  });
  it('close stops the server and the upstream', async () => {
    const up = new FakeUpstream();
    const b = await startBridge(up);
    await b.close();
    expect(up.closed).toBe(true);
    await expect(post(b, rpc('tools/list'))).rejects.toBeTruthy();
  });
});

describe('the bridge relays only the standard methods', () => {
  it('a realtime/answer message (a card answer) through the bridge is refused and reaches nothing', async () => {
    const up = new FakeUpstream();
    bridge = await startBridge(up);
    for (const method of ['realtime/answer', 'realtime/pill', 'realtime/lines', 'realtime/level', 'resources/list', 'logging/setLevel']) {
      const r = await post(bridge, rpc(method, { token: 'x', id: 1, choice: 0 }));
      expect(r.status).toBe(400);
      expect(JSON.stringify(r.json)).toMatch(/Method not allowed/);
    }
    // as a notification (no id) and inside a batch with an allowed one
    expect((await post(bridge, { jsonrpc: '2.0', method: 'realtime/answer', params: { id: 1, resume: true } })).status).toBe(400);
    expect((await post(bridge, [rpc('tools/list'), rpc('realtime/answer', {}, 2)])).status).toBe(400);
    expect(up.calls).toEqual([]);
  });
  it('the methods the agent needs still pass', async () => {
    bridge = await startBridge(new FakeUpstream());
    expect((await post(bridge, init)).status).toBe(200);
    expect((await post(bridge, rpc('tools/list'))).status).toBe(200);
    expect((await post(bridge, rpc('ping'))).status).toBe(200);
    expect((await post(bridge, { jsonrpc: '2.0', method: 'notifications/initialized' })).status).toBeLessThan(300);
  });
  it('disallowedMethod: names the first method off the list, or null', () => {
    expect(disallowedMethod(rpc('tools/call'))).toBeNull();
    expect(disallowedMethod([rpc('ping'), rpc('realtime/card')])).toBe('realtime/card');
    expect(disallowedMethod({ jsonrpc: '2.0', id: 3, result: {} })).toBeNull();
  });
});

describe('a call ends with its request', () => {
  it('the upstream call is aborted when the agent connection closes (the agent was killed)', async () => {
    const up = new FakeUpstream();
    let signal: AbortSignal | undefined;
    up.callTool = (_n, _a, s) => new Promise((_res, rej) => { signal = s; s?.addEventListener('abort', () => rej(new Error('aborted'))); });
    bridge = await startBridge(up);
    const u = new URL(bridge.url);
    const req = http.request({ host: '127.0.0.1', port: Number(u.port), path: '/mcp', method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', host: `127.0.0.1:${u.port}`, authorization: `Bearer ${bridge.token}` } });
    req.on('error', () => { /* we hang up */ });
    req.end(JSON.stringify(rpc('tools/call', { name: 'system', arguments: { action: 'pause_for_user' } }, 2)));
    await new Promise(r => setTimeout(r, 300));
    expect(signal).toBeDefined();
    expect(signal!.aborted).toBe(false);
    req.destroy();
    await new Promise(r => setTimeout(r, 300));
    expect(signal!.aborted).toBe(true);
  });
});

/**
 * clawdcursor as the bridge sees it, with the pill's Pause: a call waits on the hold and acts at the Resume, unless its
 * cancel came first (what core does with a cancelled call: src/__tests__/call-cancel.test.ts).
 */
class HeldUpstream extends FakeUpstream {
  acted: string[] = [];
  notes: [string, Record<string, unknown>][] = [];
  private resume: (() => void)[] = [];
  held = false;
  release() { this.held = false; for (const r of this.resume.splice(0)) r(); }
  async callTool(name: string, args: Record<string, unknown>, signal?: AbortSignal): Promise<ToolResult> {
    this.calls.push([name, args]);
    if (this.held) {
      await new Promise<void>((res, rej) => {
        this.resume.push(res);
        signal?.addEventListener('abort', () => rej(new Error('This operation was aborted')), { once: true });
      });
    }
    if (signal?.aborted) throw new Error('This operation was aborted');
    this.acted.push(String(args.label ?? name));
    return { content: [{ type: 'text', text: 'done' }] };
  }
  notify(method: string, params: Record<string, unknown>) { this.notes.push([method, params]); }
  onNotification() { /* nothing comes back in these tests */ }
}
const pathOf = (url: string) => new URL(url).pathname;
const batch = (label: string) => rpc('tools/call', { name: 'batch', arguments: { label } }, 7);
const settle = () => new Promise(r => setTimeout(r, 50));

describe('a stopped request\'s calls never act (found live 2026-12-20)', () => {
  it('the log: the agent\'s batch waits on the Pause, realtime stops the request, the person clicks Resume: it does not act, and says stopped', async () => {
    const up = new HeldUpstream();
    bridge = await startBridge(up);
    const codex = bridge.lease!();
    expect(codex.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/mcp\/[0-9a-f]{16}$/);
    up.held = true;                                                           // 09:40:32 control.hold by the pill
    const horse = post(bridge, batch('draw the horse'), { path: pathOf(codex.url) });   // 09:40:45 the batch arrives and waits
    await settle();
    expect(up.calls).toHaveLength(1);
    expect(up.acted).toEqual([]);
    codex.end();                                                              // "hey realtime": the request is stopped, its agent killed
    const r = await horse;                                                    // the call ends now, not at the Resume
    expect(r.json.result.isError).toBe(true);
    expect(r.json.result.content[0].text).toBe(`batch: ${STOPPED_CALL}`);
    up.release();                                                             // 09:41:02 control.release
    await settle();
    expect(up.acted).toEqual([]);                                             // 09:41:04: nothing

    // The next request (a new agent process, a new address) is not affected.
    const next = bridge.lease!();
    const ok = await post(bridge, batch('open tradingview'), { path: pathOf(next.url) });
    expect(ok.json.result.isError).toBeFalsy();
    expect(up.acted).toEqual(['open tradingview']);
  });

  it('a call the killed agent sends after the stop is refused, and nothing reaches clawdcursor', async () => {
    const up = new HeldUpstream();
    bridge = await startBridge(up);
    const old = bridge.lease!();
    old.end();
    for (const body of [batch('late'), rpc('tools/list'), init]) {
      const r = await post(bridge, body, { path: pathOf(old.url) });
      expect(r.status).toBe(410);
      expect(r.json.error).toBe(STOPPED_CALL);
    }
    expect((await post(bridge, batch('x'), { path: '/mcp/00000000deadbeef' })).status).toBe(410);   // an address never given
    expect((await post(bridge, batch('x'), { path: '/mcp/../mcp' })).status).toBe(404);
    expect(up.calls).toEqual([]);
    old.end();   // twice is once
  });

  it('ending one process ends only its calls: another process\'s call waiting on the same Pause goes on at the Resume', async () => {
    const up = new HeldUpstream();
    bridge = await startBridge(up);
    const a = bridge.lease!(), b = bridge.lease!();
    up.held = true;
    const stale = post(bridge, batch('stale'), { path: pathOf(a.url) });
    const live = post(bridge, batch('live'), { path: pathOf(b.url) });
    await settle();
    a.end();
    expect((await stale).json.result.content[0].text).toBe(`batch: ${STOPPED_CALL}`);
    up.release();
    expect((await live).json.result.isError).toBeFalsy();
    expect(up.acted).toEqual(['live']);
  });

  it('stopCalls: an instant command waiting on the Pause is cancelled too; the media keys and the next command are not', async () => {
    const up = new HeldUpstream();
    bridge = await startBridge(up);
    up.held = true;
    const instant = bridge.caller.call('window', { action: 'open_app', label: 'open paint' }).catch(e => e as Error);
    const media = bridge.direct.call('computer', { action: 'key', label: 'volume up' });
    await settle();
    bridge.stopCalls!();
    expect(((await instant) as Error).message).toBe(STOPPED_CALL);
    up.release();
    await media;
    expect(up.acted).toEqual(['volume up']);
    expect((await bridge.caller.call('window', { action: 'open_app', label: 'open notepad' })).ok).toBe(true);
    expect(up.acted).toEqual(['volume up', 'open notepad']);
  });

  it('an upstream that answers a cancelled call all the same: the answer is dropped, not scored', async () => {
    const up = new FakeUpstream();
    let answer: (r: ToolResult) => void = () => {};
    up.callTool = () => new Promise<ToolResult>(res => { answer = res; });
    bridge = await startBridge(up);
    const call = bridge.caller.call('accessibility', { action: 'invoke' }).catch(e => e as Error);
    await settle();
    bridge.stopCalls!();
    answer({ content: [{ type: 'text', text: 'Invoked (read back ✓) "OK"' }] });
    expect(((await call) as Error).message).toBe(STOPPED_CALL);
    expect(bridge.certainty.describe()).toBe('');
  });

  it('what a stopped request asked the person is withdrawn over the link: at stopCalls and when its process ends, once', async () => {
    const up = new HeldUpstream();
    bridge = await startBridge(up, { rtToken: 'r'.repeat(64) });
    const ends = () => up.notes.filter(([m]) => m === 'realtime/requestEnd');
    bridge.stopCalls!();
    expect(ends()).toEqual([['realtime/requestEnd', { token: 'r'.repeat(64) }]]);
    const l = bridge.lease!();
    l.end(); l.end();
    expect(ends()).toHaveLength(2);
  });
});

describe('the bearer check never throws', () => {
  it('sameToken compares bytes: a non-ASCII value of the right character count is just wrong', () => {
    const token = 'a'.repeat(64);
    expect(sameToken(token, token)).toBe(true);
    expect(sameToken('é'.repeat(64), token)).toBe(false);          // 64 characters, 128 bytes
    expect(sameToken('', token)).toBe(false);
  });
  it('a 64-character non-ASCII bearer is a 401, and the bridge keeps serving', async () => {
    bridge = await startBridge(new FakeUpstream());
    const u = new URL(bridge.url);
    const status = await new Promise<number>((resolve, reject) => {
      const req = http.request({ host: '127.0.0.1', port: Number(u.port), path: '/mcp', method: 'POST', headers: { host: `127.0.0.1:${u.port}`, authorization: Buffer.from(`Bearer ${'é'.repeat(64)}`, 'utf8').toString('latin1') } }, res => { res.resume(); resolve(res.statusCode ?? 0); });
      req.on('error', reject);
      req.end('{}');
    });
    expect(status).toBe(401);
    expect((await post(bridge, init)).status).toBe(200);
  });
});
