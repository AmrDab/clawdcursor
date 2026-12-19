/**
 * The agent's browser is used only when clawdcursor can prove it is its own: the browser running on the agent's profile
 * wrote its endpoint there (DevToolsActivePort: port, then /devtools/browser/<id>), and the endpoint on that port must
 * report the same id. No real browser, port or profile: fetch is a double and the profile is a temp folder.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { proveAgentBrowser, readActivePort, waitForAgentBrowser } from '../platform/agent-browser-proof';

const ID = '/devtools/browser/0b5e1a3c-1111-4222-8333-444455556666';
const OTHER = '/devtools/browser/9a8b7c6d-5555-4666-8777-888899990000';
let profile = '';
/** What answers /json/version, by port; a port not listed refuses the connection. */
const endpoints = new Map<number, unknown>();
const asked: string[] = [];

const write = (text: string) => fs.writeFileSync(path.join(profile, 'DevToolsActivePort'), text);
const version = (port: number, browserPath: string) => ({ Browser: 'Chrome/150.0.0.0', webSocketDebuggerUrl: `ws://127.0.0.1:${port}${browserPath}` });

beforeEach(() => {
  profile = fs.mkdtempSync(path.join(os.tmpdir(), 'clawd-proof-'));
  endpoints.clear(); asked.length = 0;
  vi.stubGlobal('fetch', async (url: string) => {
    asked.push(url);
    const port = Number(new URL(url).port);
    if (!endpoints.has(port)) throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } });
    const body = endpoints.get(port);
    return { ok: body !== 'error', json: async () => { if (body === 'not json') throw new SyntaxError('bad'); return body; } };
  });
});
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); fs.rmSync(profile, { recursive: true, force: true }); });

describe('the ownership proof', () => {
  it('the endpoint reports the id the profile names: the agent\'s own, reached on that browser\'s own socket', async () => {
    write(`41000\n${ID}`);
    endpoints.set(41000, version(41000, ID));
    expect(await proveAgentBrowser(profile)).toEqual({ port: 41000, wsUrl: `ws://127.0.0.1:41000${ID}` });
    expect(asked).toEqual(['http://127.0.0.1:41000/json/version']);
  });

  it('a different id (a file left by a browser that exited, its port taken since): refused', async () => {
    write(`41000\n${ID}`);
    endpoints.set(41000, version(41000, OTHER));
    expect(await proveAgentBrowser(profile)).toBeNull();
  });

  it('no file in the profile: refused, and no port is asked anything', async () => {
    endpoints.set(9333, version(9333, ID));
    expect(await proveAgentBrowser(profile)).toBeNull();
    expect(asked).toEqual([]);
  });

  it('another program\'s /json/version (an app with a debug port of its own): refused', async () => {
    write(`9333\n${ID}`);
    for (const body of [
      { Browser: 'Chrome/140.0.0.0', 'User-Agent': 'SomeApp/1.0 Electron/38.0.0', webSocketDebuggerUrl: `ws://127.0.0.1:9333${OTHER}` },
      { Browser: 'node.js/v22', webSocketDebuggerUrl: 'ws://127.0.0.1:9333/devtools/browser' },   // no id at all
      { webSocketDebuggerUrl: `ws://127.0.0.1:9444${ID}` },                                        // the id, on another port
      { webSocketDebuggerUrl: `ws://127.0.0.1:9333${ID}/extra` },
      { webSocketDebuggerUrl: 42 }, {}, null, 'not json', 'error',
    ]) {
      endpoints.set(9333, body);
      expect(await proveAgentBrowser(profile), JSON.stringify(body)).toBeNull();
    }
  });

  it('nothing answers on the port the file names: refused', async () => {
    write(`41000\n${ID}`);
    expect(await proveAgentBrowser(profile)).toBeNull();
  });

  it('a file that is not in the browser\'s form proves nothing and asks no port', async () => {
    for (const text of ['', '41000', `0\n${ID}`, `70000\n${ID}`, `41000x\n${ID}`, '41000\n/devtools/browser', '41000\n/devtools/browser/',
      '41000\n/devtools/page/0b5e1a3c-1111-4222-8333-444455556666', `41000\n${ID}@evil.example/x`, `-1\n${ID}`]) {
      write(text);
      expect(readActivePort(profile), JSON.stringify(text)).toBeNull();
      expect(await proveAgentBrowser(profile)).toBeNull();
    }
    expect(asked).toEqual([]);
    write(`41000\r\n${ID}\r\n`);
    expect(readActivePort(profile)).toEqual({ port: 41000, browserPath: ID });
  });
});

describe('waiting for a browser just started', () => {
  it('returns as soon as the browser has written its endpoint and answers as its own', async () => {
    vi.useFakeTimers();
    setTimeout(() => { write(`41000\n${ID}`); endpoints.set(41000, version(41000, ID)); }, 2000);
    const own = waitForAgentBrowser(12_000, profile);
    await vi.advanceTimersByTimeAsync(2500);
    expect(await own).toEqual({ port: 41000, wsUrl: `ws://127.0.0.1:41000${ID}` });
  });

  it('gives up after the wait when nothing on the profile proves itself', async () => {
    vi.useFakeTimers();
    write(`41000\n${ID}`);
    endpoints.set(41000, version(41000, OTHER));
    const own = waitForAgentBrowser(3000, profile);
    await vi.advanceTimersByTimeAsync(4000);
    expect(await own).toBeNull();
  });
});
