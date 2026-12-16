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
import type { ToolCaller } from './instant-runner';

export interface Content { type: string; text?: string; [k: string]: unknown }
export interface ToolResult { content: Content[]; isError?: boolean; [k: string]: unknown }

/** clawdcursor's server, as far as the bridge needs it. */
export interface Upstream {
  instructions?: string;
  listTools(): Promise<{ tools: unknown[] }>;
  callTool(name: string, args: Record<string, unknown>): Promise<ToolResult>;
  close(): Promise<void>;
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
    callTool: async (name, args) => await client.callTool({ name, arguments: args }, undefined, { timeout: 900_000 }) as ToolResult,
    close: () => client.close(),
  };
}

const textOf = (r: ToolResult): string => r.content.filter(c => c.type === 'text' && typeof c.text === 'string').map(c => c.text).join('\n');
const sameToken = (a: string, b: string): boolean => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

export async function startBridge(upstream: Upstream, o: { token?: string } = {}): Promise<Bridge> {
  const { Server } = await import('@modelcontextprotocol/sdk/server/index.js');
  const { StreamableHTTPServerTransport } = await import('@modelcontextprotocol/sdk/server/streamableHttp.js');
  const { CallToolRequestSchema, ListToolsRequestSchema } = await import('@modelcontextprotocol/sdk/types.js');
  const token = o.token ?? randomBytes(32).toString('hex');
  const certainty = new Certainty();

  /** One call to clawdcursor, scored; the result carries the certainty line. */
  const forward = async (name: string, args: Record<string, unknown>): Promise<ToolResult> => {
    const r = await upstream.callTool(name, args);
    const line = certainty.record({ tool: name, args }, textOf(r), r.isError === true);
    return line ? { ...r, content: [...r.content, { type: 'text', text: line }] } : r;
  };

  const server = http.createServer((req, res) => { void handle(req, res); });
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

    // Stateless: a server and transport for this one request, as the MCP SDK's own stateless example does.
    const s = new Server({ name: 'clawdcursor', version: '1' }, { capabilities: { tools: {} }, ...(upstream.instructions ? { instructions: upstream.instructions } : {}) });
    s.setRequestHandler(ListToolsRequestSchema, async () => await upstream.listTools() as { tools: never[] });
    s.setRequestHandler(CallToolRequestSchema, async q => {
      try { return await forward(q.params.name, (q.params.arguments ?? {}) as Record<string, unknown>) as never; }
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
