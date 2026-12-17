/**
 * One clawdcursor server for realtime, shared by the instant commands and the agent.
 *
 * Realtime owns the stdio server (`clawdcursor mcp --compact`, one process, one pill, one guard, one hand-off, with the
 * run id). The instant runner calls it directly. The agent reaches the same process through this bridge: an MCP server
 * on 127.0.0.1 only, on a random port, that wants a random per-session bearer token and a local Host header, and
 * forwards tools/list and tools/call. It is not the daemon: no lock, no token file, no port the person set.
 *
 * Every tools/call passes through here, so each one is scored (certainty.ts) from clawdcursor's own result and gets one
 * line appended. Core's results and instructions are not changed.
 */
import * as http from 'http';
import { randomBytes, timingSafeEqual } from 'crypto';
import type { McpEntry } from '../runners';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { Certainty } from './certainty';
import { createLink, type Link } from './link';
import type { ToolCaller } from './instant-runner';

export interface Content { type: string; text?: string; [k: string]: unknown }
export interface ToolResult { content: Content[]; isError?: boolean; [k: string]: unknown }

/** clawdcursor's server, as far as the bridge needs it. */
export interface Upstream {
  instructions?: string;
  listTools(): Promise<{ tools: unknown[] }>;
  /** `signal` aborts the call (the agent was killed): core's pause gate and waits honour it. */
  callTool(name: string, args: Record<string, unknown>, signal?: AbortSignal): Promise<ToolResult>;
  close(): Promise<void>;
  /** Realtime's own channel to the server (link.ts): custom notifications each way. Not reachable from the agent's side of the bridge. */
  notify?(method: string, params: Record<string, unknown>): void;
  onNotification?(fn: (method: string, params: Record<string, unknown>) => void): void;
}

export interface Bridge {
  /** http://127.0.0.1:<port>/mcp */
  url: string;
  token: string;
  /** The instant runner's way in: the same server, scored the same way. */
  caller: ToolCaller;
  /** The same server, not scored: a call that is not a step of any request (the media keys). */
  direct: ToolCaller;
  certainty: Certainty;
  /** The pill and voice-card channel to this server (link.ts); absent when the upstream has none. */
  link?: Link;
  close(): Promise<void>;
}

/**
 * Start clawdcursor's stdio MCP server and connect to it (the same client calls as api.ts). The SDK is imported up front, so
 * the process is spawned during this call, not after a module load: the caller can start the speech model right after it.
 */
export async function connectUpstream(entry: McpEntry): Promise<Upstream> {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) if (typeof v === 'string') env[k] = v;
  const transport = new StdioClientTransport({ command: entry.command, args: entry.args, env: { ...env, ...entry.env }, stderr: 'ignore' });
  const client = new Client({ name: 'clawdcursor-realtime', version: '1' });
  await client.connect(transport);
  return {
    instructions: client.getInstructions(),
    listTools: async () => ({ tools: (await client.listTools()).tools }),
    // pause_for_user waits for the person at the screen
    callTool: async (name, args, signal) => await client.callTool({ name, arguments: args }, undefined, { timeout: 900_000, ...(signal ? { signal } : {}) }) as ToolResult,
    close: () => client.close(),
    notify: (method, params) => { void client.notification({ method, params } as never).catch(() => { /* the server is gone */ }); },
    onNotification: fn => { client.fallbackNotificationHandler = async n => { fn(n.method, (n.params ?? {}) as Record<string, unknown>); }; },
  };
}

/**
 * The only MCP methods the agent may send through the bridge. Anything else, in particular a `realtime/...` message (pill
 * states, a card's answer), is refused here and never reaches clawdcursor: those are realtime's own channel to the server,
 * and the agent must not be able to answer its own approval card.
 */
export const BRIDGE_METHODS: ReadonlySet<string> = new Set(['initialize', 'notifications/initialized', 'notifications/cancelled', 'ping', 'tools/list', 'tools/call']);

/** The first method in a JSON-RPC body (one message or a batch) that is not on the list, or null when all are. */
export function disallowedMethod(body: unknown): string | null {
  for (const m of Array.isArray(body) ? body : [body]) {
    const method = (m as { method?: unknown } | null)?.method;
    if (method === undefined) continue;   // a response to a request the server made: no method
    if (typeof method !== 'string' || !BRIDGE_METHODS.has(method)) return String(method);
  }
  return null;
}

const textOf = (r: ToolResult): string => r.content.filter(c => c.type === 'text' && typeof c.text === 'string').map(c => c.text).join('\n');
/** Compared as bytes: a non-ASCII header of the same character count has a different byte length, and timingSafeEqual throws on that. */
export const sameToken = (a: string, b: string): boolean => {
  const x = Buffer.from(a), y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
};

export async function startBridge(upstream: Upstream, o: { token?: string; rtToken?: string } = {}): Promise<Bridge> {
  const { Server } = await import('@modelcontextprotocol/sdk/server/index.js');
  const { StreamableHTTPServerTransport } = await import('@modelcontextprotocol/sdk/server/streamableHttp.js');
  const { CallToolRequestSchema, ListToolsRequestSchema } = await import('@modelcontextprotocol/sdk/types.js');
  const token = o.token ?? randomBytes(32).toString('hex');
  const certainty = new Certainty();

  /** One call to clawdcursor, scored; the result carries the certainty line. */
  const forward = async (name: string, args: Record<string, unknown>, signal?: AbortSignal): Promise<ToolResult> => {
    const r = await upstream.callTool(name, args, signal);
    const line = certainty.record({ tool: name, args }, textOf(r), r.isError === true);
    return line ? { ...r, content: [...r.content, { type: 'text', text: line }] } : r;
  };

  // Whatever goes wrong in one request is that request's 500: an unhandled rejection here would end realtime.
  const server = http.createServer((req, res) => { handle(req, res).catch(e => { try { reply(res, 500, (e as Error).message); } catch { /* the connection is gone */ } }); });
  const reply = (res: http.ServerResponse, status: number, message: string) => {
    if (res.headersSent) return;
    res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify({ error: message }));
  };
  let port = 0;

  async function handle(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    // A page whose DNS name was rebound to 127.0.0.1 sends its own Host: only a local name is served.
    const host = (req.headers.host ?? '').toLowerCase();
    if (host !== `127.0.0.1:${port}` && host !== `localhost:${port}`) return reply(res, 403, 'Host not allowed');
    const sent = /^Bearer (.+)$/.exec(req.headers.authorization ?? '')?.[1] ?? '';
    if (!sameToken(sent, token)) return reply(res, 401, 'Unauthorized');
    if ((req.url ?? '').split('?')[0] !== '/mcp') return reply(res, 404, 'Not found');
    if (req.method !== 'POST') { res.setHeader('allow', 'POST'); return reply(res, 405, 'POST only'); }
    let body: unknown;
    try {
      const chunks: Buffer[] = []; let size = 0;
      for await (const c of req) { size += (c as Buffer).length; if (size > 16_000_000) return reply(res, 413, 'Too large'); chunks.push(c as Buffer); }
      body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    } catch { return reply(res, 400, 'Bad JSON'); }

    const refused = disallowedMethod(body);
    if (refused !== null) return reply(res, 400, `Method not allowed: ${refused.slice(0, 60)}`);

    // Stateless: a server and transport for this one request, as the MCP SDK's own stateless example does.
    const s = new Server({ name: 'clawdcursor', version: '1' }, { capabilities: { tools: {} }, ...(upstream.instructions ? { instructions: upstream.instructions } : {}) });
    s.setRequestHandler(ListToolsRequestSchema, async () => await upstream.listTools() as { tools: never[] });
    // The call ends when the agent's request does: its connection closed (the agent was killed) or it sent a cancel.
    const gone = new AbortController();
    res.on('close', () => gone.abort());
    s.setRequestHandler(CallToolRequestSchema, async (q, extra) => {
      extra.signal?.addEventListener('abort', () => gone.abort());
      try { return await forward(q.params.name, (q.params.arguments ?? {}) as Record<string, unknown>, gone.signal) as never; }
      catch (e) { return { content: [{ type: 'text', text: `${q.params.name}: ${(e as Error).message}` }], isError: true }; }
    });
    const t = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    res.on('close', () => { void t.close(); void s.close(); });
    try { await s.connect(t); await t.handleRequest(req, res, body); }
    catch (e) { reply(res, 500, (e as Error).message); }
  }

  await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', () => resolve()); });
  port = (server.address() as { port: number }).port;

  return {
    url: `http://127.0.0.1:${port}/mcp`,
    token,
    certainty,
    ...(o.rtToken && upstream.notify && upstream.onNotification ? { link: createLink({ notify: upstream.notify.bind(upstream), onNotification: upstream.onNotification.bind(upstream) }, o.rtToken) } : {}),
    direct: {
      async call(tool, args) {
        const r = await upstream.callTool(tool, args);
        const text = textOf(r);
        return { ok: r.isError !== true && !/\[(?:failed|refused)\b/.test(text), text };
      },
    },
    caller: {
      async call(tool, args) {
        const r = await forward(tool, args);
        const text = textOf(r);
        return { ok: r.isError !== true && !/\[(?:failed|refused)\b/.test(text), text };
      },
    },
    close: async () => {
      await new Promise<void>(r => { server.close(() => r()); server.closeAllConnections?.(); });
      await upstream.close().catch(() => { /* gone */ });
    },
  };
}
