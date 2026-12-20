/**
 * The command lines `clawdcursor task` runs. The agent CLI gets exactly one MCP server, this clawdcursor (the same
 * entry point and Node that run `clawdcursor task`, so the version matches), and none of its own built-in tools.
 */
import { CLAUDE_ISOLATION, CODEX_ISOLATION, SERVER_NAME, hostSessionEnv, toml, type CliCommand } from './hosts';

/** How the agent starts clawdcursor's stdio MCP server. `runId` reaches the server, which writes it in its session header. */
export interface McpEntry { command: string; args: string[]; env: Record<string, string> }

/** Or an MCP server already running on this machine (realtime's bridge): a URL and a bearer token. */
export interface McpHttp { url: string; token: string }
/** The environment variable Codex reads the bearer token from. */
export const BRIDGE_TOKEN_ENV = 'CLAWDCURSOR_BRIDGE_TOKEN';

export function mcpEntry(o: { node: string; coreEntry: string; runId: string; granular?: boolean }): McpEntry {
  return { command: o.node, args: [o.coreEntry, 'mcp', ...(o.granular ? [] : ['--compact'])], env: { CLAWDCURSOR_RUN_ID: o.runId } };
}

export const SYSTEM_PROMPT = [
  'You are testing clawdcursor, a desktop-automation MCP server.',
  `Its tools (mcp__${SERVER_NAME}__*) are the only tools you have: do the user's task on this computer's desktop with them.`,
  'Keep your messages short.',
  'When the task is done, or you cannot go on, end your final message with one line:',
  '"PASS: <what you did>" when the task is done, or "FAIL: <why not>" when it is not.',
].join(' ');

/** Claude Code's --mcp-config file: clawdcursor over stdio, nothing else. */
export function claudeMcpConfig(entry: McpEntry | McpHttp): string {
  if ('url' in entry) return JSON.stringify({ mcpServers: { [SERVER_NAME]: { type: 'http', url: entry.url, headers: { Authorization: `Bearer ${entry.token}` } } } }, null, 2);
  return JSON.stringify({ mcpServers: { [SERVER_NAME]: { type: 'stdio', command: entry.command, args: entry.args, env: entry.env } } }, null, 2);
}

/** One user message for --input-format stream-json. */
export function streamJsonUser(text: string): string {
  return `${JSON.stringify({ type: 'user', message: { role: 'user', content: [{ type: 'text', text }] } })}\n`;
}

/**
 * claude -p, streaming JSON both ways, with clawdcursor as its only MCP server and only tools, none of the owner's
 * settings, and the task on stdin. `model` unset = the owner's default model.
 */
export function claudeTaskCommand(o: { exe: string; model?: string; mcpConfigPath: string; task: string; systemPrompt?: string;
  /** Credentials in the environment that would be used in place of the person's sign-in (detect.ts `dropEnv`): not passed on. */ dropEnv?: string[] }): CliCommand {
  return {
    unsetEnv: [...hostSessionEnv(), ...(o.dropEnv ?? [])],
    // claude -p starts the model without waiting for a server slower than its connect window: init says "pending",
    // the agent has no tools and may invent a PASS (a clawdcursor cold start on macOS, 2026-11-15). Wait for it, up to 60 s.
    env: { MCP_CONNECTION_NONBLOCKING: 'false', MCP_TIMEOUT: '60000' },
    cmd: o.exe,
    args: [
      '-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose',
      '--mcp-config', o.mcpConfigPath,
      ...CLAUDE_ISOLATION,                       // only that server; no built-in tool; no skill or slash command; nothing saved
      '--setting-sources', '',                   // none of the owner's settings files: no hooks, plugins, permissions or CLAUDE.md
      '--allowedTools', `mcp__${SERVER_NAME}__*`,
      '--permission-mode', 'dontAsk',            // nobody is there to approve: anything not allowed above is denied, not asked
      '--append-system-prompt', o.systemPrompt ?? SYSTEM_PROMPT,
      ...(o.model ? ['--model', o.model] : []),
    ],
    stdin: streamJsonUser(o.task),
  };
}

/**
 * codex exec --json with clawdcursor as its only MCP server: none of the owner's config.toml, plugins, shell tool or
 * AGENTS.md. Codex has no system prompt flag here, so the instructions lead the prompt on stdin. `model` unset = Codex's default.
 */
export function codexTaskCommand(o: { exe: string; model?: string; entry: McpEntry | McpHttp; workDir: string; lastMessagePath: string; task: string; systemPrompt?: string;
  /** As for Claude Code (detect.ts `dropEnv`). */ dropEnv?: string[] }): CliCommand {
  const s = `mcp_servers.${SERVER_NAME}`;
  const e = o.entry;
  const server = 'url' in e
    ? ['-c', `${s}.url=${toml(e.url)}`, '-c', `${s}.bearer_token_env_var=${toml(BRIDGE_TOKEN_ENV)}`]
    : ['-c', `${s}.command=${toml(e.command)}`, '-c', `${s}.args=${toml(e.args)}`, ...Object.entries(e.env).flatMap(([k, v]) => ['-c', `${s}.env.${k}=${toml(v)}`])];
  return {
    cmd: o.exe,
    ...(o.dropEnv?.length ? { unsetEnv: o.dropEnv } : {}),
    ...('url' in e ? { env: { [BRIDGE_TOKEN_ENV]: e.token } } : {}),
    args: [
      'exec', '--json',
      ...CODEX_ISOLATION,
      ...server,
      '-c', `${s}.startup_timeout_sec=60`,       // a cold start on Windows can take longer than the 10 s default
      '-c', `${s}.tool_timeout_sec=900`,         // pause_for_user waits for the person at the screen
      '-c', `${s}.default_tools_approval_mode=${toml('approve')}`,   // nobody is there to approve each call
      '-c', `approval_policy=${toml('never')}`,
      ...(o.model ? ['--model', o.model] : []),
      '--cd', o.workDir,
      '--output-last-message', o.lastMessagePath,
      '-',                                       // the prompt comes on stdin
    ],
    stdin: `${o.systemPrompt ?? SYSTEM_PROMPT}\n\nTask: ${o.task}\n`,
  };
}

/** Show a command line the way a person would type it (for the run log and the docs; it is never run through a shell). */
export function displayCommand(c: CliCommand): string {
  const q = (a: string) => (a === '' ? '""' : /[\s"'$`\\|&;<>()*?[\]{}]/.test(a) ? `'${a.replace(/'/g, `'\\''`)}'` : a);
  return [c.cmd, ...c.args].map(q).join(' ');
}
