import { describe, it, expect } from 'vitest';
import { claudeMcpConfig, claudeTaskCommand, codexTaskCommand, mcpEntry, SYSTEM_PROMPT } from '../src/runners';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { resolveRunner, runTask } from '../src/task';
import type { CliStatus } from '../src/detect';
import { ALLOW_KEY_ENV, claudeAuthLine, claudeAuthOf, codexAuthOf, keyUse, parseClaudeAuth, parseCodexModels, settleAgent, signInCommand, parseCodexLogin } from '../src/detect';
import { hostSessionEnv } from '../src/hosts';

const entry = mcpEntry({ node: '/usr/bin/node', coreEntry: '/opt/clawdcursor/dist/surface/cli.js', runId: '2026-11-15T07-00-43-532Z' });
const flag = (args: string[], name: string) => args[args.indexOf(name) + 1];

describe('the MCP server the agent gets', () => {
  it('is the running core itself, on the compact surface, told its run id', () => {
    expect(entry).toEqual({ command: '/usr/bin/node', args: ['/opt/clawdcursor/dist/surface/cli.js', 'mcp', '--compact'],
      env: { CLAWDCURSOR_RUN_ID: '2026-11-15T07-00-43-532Z' } });
    expect(mcpEntry({ node: 'n', coreEntry: 'c', runId: 'r', granular: true }).args).toEqual(['c', 'mcp']);
  });
  it('is the only server in Claude Code\'s --mcp-config', () => {
    const cfg = JSON.parse(claudeMcpConfig(entry));
    expect(Object.keys(cfg.mcpServers)).toEqual(['clawdcursor']);
    expect(cfg.mcpServers.clawdcursor).toEqual({ type: 'stdio', ...entry });
  });
});

describe('claude -p', () => {
  const cmd = claudeTaskCommand({ exe: '/bin/claude', mcpConfigPath: '/tmp/run/mcp.json', task: 'Open Notepad and type hello' });
  const a = cmd.args;

  it('streams JSON both ways, in print mode', () => {
    expect(a[0]).toBe('-p');
    expect(flag(a, '--input-format')).toBe('stream-json');
    expect(flag(a, '--output-format')).toBe('stream-json');
    expect(a).toContain('--verbose');
  });
  it('connects only clawdcursor (strict MCP config) and allows only its tools', () => {
    expect(flag(a, '--mcp-config')).toBe('/tmp/run/mcp.json');
    expect(a).toContain('--strict-mcp-config');
    expect(flag(a, '--allowedTools')).toBe('mcp__clawdcursor__*');
  });
  it('turns every built-in tool off, and anything not allowed is denied, never asked', () => {
    expect(flag(a, '--tools')).toBe('');
    expect(flag(a, '--permission-mode')).toBe('dontAsk');
    expect(a.join(' ')).not.toMatch(/dangerously|bypassPermissions/);
  });
  it('loads none of the owner\'s settings, skills or saved sessions', () => {
    expect(flag(a, '--setting-sources')).toBe('');
    expect(a).toContain('--disable-slash-commands');
    expect(a).toContain('--no-session-persistence');
  });
  it('adds the short system prompt that asks for a PASS/FAIL line', () => {
    expect(flag(a, '--append-system-prompt')).toBe(SYSTEM_PROMPT);
    expect(SYSTEM_PROMPT).toMatch(/PASS: .*FAIL: /);
  });
  it('waits for the clawdcursor server before the first turn, up to 60 s', () => {
    expect(claudeTaskCommand({ exe: 'claude', mcpConfigPath: 'm.json', task: 't' }).env).toEqual({ MCP_CONNECTION_NONBLOCKING: 'false', MCP_TIMEOUT: '60000' });
  });
  it('sends the task as one stream-json user message on stdin, not on the command line', () => {
    expect(a.join(' ')).not.toContain('Notepad');
    expect(cmd.stdin!.endsWith('\n')).toBe(true);
    expect(JSON.parse(cmd.stdin!)).toEqual({ type: 'user', message: { role: 'user', content: [{ type: 'text', text: 'Open Notepad and type hello' }] } });
  });
  it('names a model only when one is asked for (else the owner\'s default)', () => {
    expect(a).not.toContain('--model');
    expect(flag(claudeTaskCommand({ exe: 'c', model: 'sonnet', mcpConfigPath: 'm', task: 't' }).args, '--model')).toBe('sonnet');
  });
});

describe('codex exec', () => {
  const cmd = codexTaskCommand({ exe: '/bin/codex', entry, workDir: '/tmp/run', lastMessagePath: '/tmp/run/last.txt', task: 'Open Notepad' });
  const a = cmd.args;
  const configs = a.filter((_, i) => a[i - 1] === '-c');

  it('runs exec with JSON events, the prompt on stdin', () => {
    expect(a.slice(0, 2)).toEqual(['exec', '--json']);
    expect(a[a.length - 1]).toBe('-');
    expect(cmd.stdin).toContain('Task: Open Notepad');
    expect(cmd.stdin!.startsWith(SYSTEM_PROMPT)).toBe(true);
    expect(flag(a, '--cd')).toBe('/tmp/run');
    expect(flag(a, '--output-last-message')).toBe('/tmp/run/last.txt');
  });
  it('configures clawdcursor over stdio as its only MCP server, in TOML', () => {
    expect(configs).toContain('mcp_servers.clawdcursor.command="/usr/bin/node"');
    expect(configs).toContain('mcp_servers.clawdcursor.args=["/opt/clawdcursor/dist/surface/cli.js","mcp","--compact"]');
    expect(configs).toContain('mcp_servers.clawdcursor.env.CLAWDCURSOR_RUN_ID="2026-11-15T07-00-43-532Z"');
    expect(configs).toContain('mcp_servers.clawdcursor.default_tools_approval_mode="approve"');
    expect(configs).toContain('approval_policy="never"');
    expect(a).toContain('--ignore-user-config');
  });
  it('turns the built-ins off: no plugins, no shell tool, no AGENTS.md, read-only sandbox', () => {
    expect(a.filter((_, i) => a[i - 1] === '--disable')).toEqual(['plugins', 'shell_tool']);
    expect(configs).toContain('project_doc_max_bytes=0');
    expect(flag(a, '--sandbox')).toBe('read-only');
    expect(a.join(' ')).not.toContain('dangerously');
  });
  it('a Windows path survives the TOML quoting', () => {
    const win = codexTaskCommand({ exe: 'codex', entry: mcpEntry({ node: 'C:\\Program Files\\nodejs\\node.exe', coreEntry: 'C:\\x\\cli.js', runId: 'r' }),
      workDir: 'w', lastMessagePath: 'l', task: 't' });
    const c = win.args.filter((_, i) => win.args[i - 1] === '-c');
    expect(c).toContain('mcp_servers.clawdcursor.command="C:\\\\Program Files\\\\nodejs\\\\node.exe"');
  });
  it('names a model only when one is asked for', () => {
    expect(a).not.toContain('--model');
    const named = codexTaskCommand({ exe: 'c', model: 'gpt-5.5', entry, workDir: 'w', lastMessagePath: 'l', task: 't' });
    expect(flag(named.args, '--model')).toBe('gpt-5.5');
  });
});

const cli = (id: 'claude' | 'codex', o: Partial<CliStatus> = {}): CliStatus =>
  ({ id, exe: `/bin/${id}`, version: '1', signedIn: true, detail: null, fix: null, ...o });

describe('choosing the runner', () => {
  const none = (id: 'claude' | 'codex') => cli(id, { exe: null, signedIn: null, fix: `${id} is not installed: install it.` });
  it('defaults to Claude Code when it is installed and signed in, then Codex', async () => {
    expect(await resolveRunner(undefined, {}, { claude: async () => cli('claude'), codex: async () => cli('codex') })).toMatchObject({ runner: 'claude' });
    expect(await resolveRunner(undefined, {}, { claude: async () => cli('claude', { signedIn: false }), codex: async () => cli('codex') })).toMatchObject({ runner: 'codex' });
  });
  it('the runner doctor --setup picked comes before the guess; --with before both', async () => {
    const d = { claude: async () => cli('claude'), codex: async () => cli('codex') };
    expect(await resolveRunner(undefined, { runner: 'codex' }, d)).toMatchObject({ runner: 'codex' });
    expect(await resolveRunner('claude', { runner: 'codex' }, d)).toMatchObject({ runner: 'claude' });
    expect(await resolveRunner('anthropic', {}, d)).toEqual({ runner: 'anthropic' });
  });
  it('a CLI that is not signed in gives its one-line next step', async () => {
    const r = await resolveRunner('claude', {}, { claude: async () => cli('claude', { signedIn: false, fix: 'Claude Code is not signed in: run `claude` once and sign in.' }), codex: async () => none('codex') });
    expect(r).toEqual({ error: 'Claude Code is not signed in: run `claude` once and sign in.' });
  });
  it('nothing usable: says how to get one', async () => {
    const r = await resolveRunner(undefined, {}, { claude: async () => none('claude'), codex: async () => none('codex') });
    expect('error' in r && r.error).toMatch(/No signed-in agent CLI found.*codex login.*doctor --setup/);
  });
  it('rejects an unknown runner', async () => {
    expect(await resolveRunner('gemini', {}, { claude: async () => cli('claude'), codex: async () => cli('codex') })).toEqual({ error: expect.stringMatching(/Unknown runner "gemini"/) });
  });
});

describe('sign-in status', () => {
  it('reads claude auth status --json, never the email', () => {
    const r = parseClaudeAuth(JSON.stringify({ loggedIn: true, authMethod: 'claude.ai', subscriptionType: 'max', apiProvider: 'firstParty', email: 'someone@example.com' }));
    expect(r).toEqual({ signedIn: true, detail: 'claude.ai, max subscription', plan: true });
    expect(parseClaudeAuth(JSON.stringify({ loggedIn: false }))).toEqual({ signedIn: false, detail: null });
    expect(parseClaudeAuth('unknown command')).toEqual({ signedIn: null, detail: null });
  });
  it('reads codex login status', () => {
    expect(parseCodexLogin({ code: 0, out: 'Logged in using ChatGPT\n' })).toEqual({ signedIn: true, detail: 'Logged in using ChatGPT' });
    expect(parseCodexLogin({ code: 1, out: 'Not logged in\n' })).toEqual({ signedIn: false, detail: null });
    expect(parseCodexLogin(null)).toEqual({ signedIn: null, detail: null });
  });
});

describe('a key in the environment does not take the place of the sign-in', () => {
  const planOut = JSON.stringify({ loggedIn: true, authMethod: 'claude.ai', subscriptionType: 'max', apiProvider: 'firstParty' });
  const keyOut = JSON.stringify({ loggedIn: true, authMethod: 'api_key', apiProvider: 'firstParty', apiKeySource: 'ANTHROPIC_API_KEY' });
  it('only a claude.ai sign-in is a plan: a key or a token is not', () => {
    expect(parseClaudeAuth(planOut).plan).toBe(true);
    expect(parseClaudeAuth(keyOut).plan).toBeUndefined();
    expect(parseClaudeAuth(JSON.stringify({ loggedIn: true, authMethod: 'oauth_token' })).plan).toBeUndefined();
    expect(parseClaudeAuth(JSON.stringify({ loggedIn: false, authMethod: 'claude.ai' })).plan).toBeUndefined();
  });
  it('signed in to a plan behind the key: the key is dropped and the sign-in is what is reported', () => {
    expect(claudeAuthOf(['ANTHROPIC_API_KEY'], parseClaudeAuth(keyOut), parseClaudeAuth(planOut)))
      .toEqual({ signedIn: true, detail: 'claude.ai, max subscription', dropEnv: ['ANTHROPIC_API_KEY'] });
  });
  it('not signed in without the key (or it could not be asked): the environment is left alone, and the key is named as what it runs on', () => {
    for (const own of [parseClaudeAuth(JSON.stringify({ loggedIn: false })), parseClaudeAuth('unknown command'), null, parseClaudeAuth(JSON.stringify({ loggedIn: true, authMethod: 'api_key' }))]) {
      const r = claudeAuthOf(['ANTHROPIC_API_KEY'], parseClaudeAuth(keyOut), own);
      expect(r).toEqual({ signedIn: true, detail: 'api_key', keyEnv: ['ANTHROPIC_API_KEY'] });
      expect(r.dropEnv).toBeUndefined();
    }
  });
  it('no key in the environment: nothing is dropped and nothing is asked twice', () => {
    expect(claudeAuthOf([], parseClaudeAuth(planOut), null)).toEqual({ signedIn: true, detail: 'claude.ai, max subscription' });
  });
  it('the command drops exactly the named variables, for the task runner too', () => {
    const o = { exe: '/bin/claude', mcpConfigPath: '/tmp/m.json', task: 't' };
    expect(claudeTaskCommand({ ...o, dropEnv: ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN'] }).unsetEnv).toEqual(expect.arrayContaining(['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN']));
    expect(claudeTaskCommand(o).unsetEnv).toEqual(hostSessionEnv());
  });
  it('one line says which it runs on; nothing when that is not known', () => {
    expect(claudeAuthLine(cli('claude', { detail: 'claude.ai, max subscription', dropEnv: ['ANTHROPIC_API_KEY'] })))
      .toBe('Claude Code runs on your sign-in (claude.ai, max subscription): ANTHROPIC_API_KEY in the environment is not passed to it.');
    expect(claudeAuthLine(cli('claude', { detail: 'api_key', keyEnv: ['ANTHROPIC_API_KEY'] }))).toBeNull();   // a key is asked about (settleAgent), not just said
    expect(claudeAuthLine(cli('codex', { detail: 'Logged in using ChatGPT', dropEnv: ['CODEX_API_KEY'] }))).toBe('Codex runs on your sign-in: CODEX_API_KEY in the environment is not passed to it.');
    expect(claudeAuthLine(cli('claude', { detail: 'claude.ai, max subscription' }))).toBe('Claude Code runs on your sign-in (claude.ai, max subscription).');
    expect(claudeAuthLine(cli('claude', { signedIn: null }))).toBeNull();
    expect(claudeAuthLine(cli('codex', { detail: 'Logged in using ChatGPT' }))).toBeNull();
  });
});

describe('an agent that is not ready is asked about before anything runs', () => {
  const gate = (o: { isTTY?: boolean; answers?: string[]; env?: NodeJS.ProcessEnv; other?: CliStatus; after?: CliStatus[] } = {}) => {
    const lines: string[] = [];
    const asked: string[] = [];
    const signedIn: string[] = [];
    const answers = [...(o.answers ?? [])], after = [...(o.after ?? [])];
    return { lines, asked, signedIn, io: { isTTY: o.isTTY ?? true, ask: async (q: string) => { asked.push(q); if (!answers.length) throw new Error('asked once too often'); return answers.shift()!; },
      out: (l: string) => lines.push(l), env: o.env ?? {}, other: o.other, otherCommand: 'clawdcursor realtime --agent codex',
      signIn: async (s: CliStatus) => { signedIn.push(s.id); return after.shift()!; } } };
  };
  const onEnvKey = cli('claude', { detail: 'api_key', keyEnv: ['ANTHROPIC_API_KEY'] });
  const plan = cli('claude', { detail: 'claude.ai, max subscription', dropEnv: ['ANTHROPIC_API_KEY'] });
  const codexPlan = cli('codex', { detail: 'Logged in using ChatGPT' });

  it('what counts as a key: one from the environment, or a sign-in that is itself an API key; a plan sign-in does not', () => {
    expect(keyUse(onEnvKey)).toBe('ANTHROPIC_API_KEY from the environment');
    expect(keyUse(cli('claude', { signedIn: null, keyEnv: ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN'] }))).toBe('ANTHROPIC_API_KEY and ANTHROPIC_AUTH_TOKEN from the environment');
    expect(keyUse(cli('codex', { keyLogin: true }))).toBe('the API key it is signed in with');
    expect(keyUse(plan)).toBeNull();
    expect(keyUse(codexPlan)).toBeNull();
  });
  it('on a plan: no question and no line', async () => {
    const g = gate();
    expect(await settleAgent(plan, g.io)).toBe(plan);
    expect(g.lines).toEqual([]);
    expect(g.asked).toEqual([]);
  });
  it('in a terminal: every way on in plain words, who is billed included; the word key uses the key', async () => {
    const g = gate({ answers: [' Key '], other: codexPlan });
    expect(await settleAgent(onEnvKey, g.io)).toBe(onEnvKey);
    expect(g.lines.slice(0, 5)).toEqual([
      'Claude Code is not signed in to a plan. It would run on ANTHROPIC_API_KEY from the environment.',
      '  1. Sign in to Claude Code now, to use your plan (opens your browser).',
      '  2. Use Codex instead: it is signed in.',
      '  3. Stop.',
      "  Or type \"key\" to use the key: requests are billed to that key's account.",
    ]);
    expect(g.asked).toEqual(['Type a number from 1 to 3, or key, then Enter [1]: ']);
    expect(g.lines[5]).toBe(`Using the key: requests are billed to that key's account. Set ${ALLOW_KEY_ENV}=1 to skip this question.`);
    expect(g.signedIn).toEqual([]);
  });
  it('Enter alone signs in, never the key: it goes on with what the CLI says afterwards', async () => {
    for (const answer of ['', '1']) {
      const g = gate({ answers: [answer], after: [plan] });
      expect(await settleAgent(onEnvKey, g.io)).toBe(plan);
      expect(g.signedIn).toEqual(['claude']);
      expect(g.lines.at(-1)).toBe('Signed in to Claude Code.');
    }
  });
  it('a sign-in that did not finish is said, and the same choices are asked again', async () => {
    const g = gate({ answers: ['1', '2'], after: [onEnvKey] });
    expect(await settleAgent(onEnvKey, g.io)).toBeNull();
    expect(g.lines).toContain('The sign-in did not finish.');
    expect(g.asked).toHaveLength(2);
  });
  it('the other agent, when it is chosen', async () => {
    const g = gate({ answers: ['2'], other: codexPlan });
    expect(await settleAgent(onEnvKey, g.io)).toBe(codexPlan);
    expect(g.signedIn).toEqual([]);
  });
  it('with no other agent ready there is no such row, and the numbers close up', async () => {
    const g = gate({ answers: ['2'] });   // 2 was Stop before too: it must never become the key
    expect(await settleAgent(onEnvKey, g.io)).toBeNull();
    expect(g.lines.join('\n')).not.toContain('Codex');
  });
  it('Stop, and anything that is not one of the choices, stops: no number is ever the key', async () => {
    for (const answer of ['3', '4', '0', '5', '11', 'y', 'yes', '1.', '-1', 'keys', 'the key']) {
      const g = gate({ answers: [answer], other: codexPlan });
      expect(await settleAgent(onEnvKey, g.io)).toBeNull();
      expect(g.signedIn).toEqual([]);
      expect(g.lines.at(-1)).toBe('Stopped. Nothing was run, so nothing was billed. Choose the agent and model with `clawdcursor doctor`.');
    }
  });
  it('signed out with no key: the same question without the key', async () => {
    expect(await settleAgent(cli('claude', { signedIn: false }), gate({ answers: ['key'] }).io)).toBeNull();
    const g = gate({ answers: ['1'], other: codexPlan, after: [cli('claude', { detail: 'claude.ai' })] });
    expect(await settleAgent(cli('claude', { signedIn: false, fix: 'x' }), g.io)).toMatchObject({ id: 'claude', signedIn: true });
    expect(g.lines.slice(0, 4)).toEqual(['Claude Code is not signed in.', '  1. Sign in to Claude Code now, to use your plan (opens your browser).', '  2. Use Codex instead: it is signed in.', '  3. Stop.']);
  });
  it('no terminal to ask in: it does not run, is not asked, and says every way on', async () => {
    const g = gate({ isTTY: false, other: codexPlan });
    expect(await settleAgent(onEnvKey, g.io)).toBeNull();
    expect(g.asked).toEqual([]);
    expect(g.signedIn).toEqual([]);
    expect(g.lines).toEqual([`Claude Code is not signed in to a plan. It would run on ANTHROPIC_API_KEY from the environment. Nothing was run, so nothing was billed. To use your plan, run \`claude auth login\`. To run on the key, set ${ALLOW_KEY_ENV}=1. Or use Codex, which is signed in: \`clawdcursor realtime --agent codex\`.`]);
  });
  it(`${ALLOW_KEY_ENV}=1: runs with one line and no question, with or without a terminal; any other value does not count`, async () => {
    for (const isTTY of [true, false]) {
      const g = gate({ isTTY, env: { [ALLOW_KEY_ENV]: '1' } });
      expect(await settleAgent(onEnvKey, g.io)).toBe(onEnvKey);
      expect(g.asked).toEqual([]);
      expect(g.lines).toEqual([`Claude Code runs on ANTHROPIC_API_KEY from the environment (${ALLOW_KEY_ENV} is set): requests are billed to that key's account.`]);
    }
    expect(await settleAgent(onEnvKey, gate({ isTTY: false, env: { [ALLOW_KEY_ENV]: 'true' } }).io)).toBeNull();
  });
  it('Codex signed in with an API key is the same question', async () => {
    const g = gate({ answers: ['2'] });
    expect(await settleAgent(cli('codex', { detail: 'Logged in using an API key', keyLogin: true }), g.io)).toBeNull();
    expect(g.lines.slice(0, 2)).toEqual(['Codex is not signed in to a plan. It would run on the API key it is signed in with.', '  1. Sign in to Codex now, to use your plan (opens your browser).']);
  });
  it('the sign-in is the CLI\'s own command, without the keys in the environment', () => {
    expect(signInCommand(cli('claude'))).toMatchObject({ args: ['auth', 'login'] });
    expect(signInCommand(cli('claude')).unsetEnv).toEqual(expect.arrayContaining(['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN']));
    expect(signInCommand(cli('codex'))).toEqual({ args: ['login'], unsetEnv: ['CODEX_API_KEY'] });
  });
  it('Codex\'s models: the listed ones in its order, at most eight; hidden ones, odd names and other output are left out', () => {
    const m = (slug: string, priority: number, visibility = 'list', more = {}) => ({ slug, display_name: slug.toUpperCase(), visibility, priority, ...more });
    expect(parseCodexModels(JSON.stringify({ models: [m('b', 2), m('hidden', 0, 'hide'), m('a', 1, 'list', { description: 'Best.' }), m('--flag', 3), m('Has Space', 4)] })))
      .toEqual([{ alias: 'a', label: 'A', hint: 'Best.' }, { alias: 'b', label: 'B' }]);
    expect(parseCodexModels(JSON.stringify({ models: Array.from({ length: 12 }, (_, i) => m(`m${i}`, i)) }))).toHaveLength(8);
    for (const bad of ['', 'error: unknown command', '{}', '[]', 'null']) expect(parseCodexModels(bad)).toEqual([]);
  });

  it('Claude Code signed in with an API key and no key in the environment is on a key too', () => {
    const own = parseClaudeAuth(JSON.stringify({ loggedIn: true, authMethod: 'api_key', apiProvider: 'firstParty' }));
    expect(own.key).toBe(true);
    expect(claudeAuthOf([], own, null)).toEqual({ signedIn: true, detail: 'api_key', keyLogin: true });
    expect(parseClaudeAuth(JSON.stringify({ loggedIn: true, authMethod: 'claude.ai' })).key).toBeUndefined();
  });
  it('codex login status with an API key: known as a key, and no part of the key is kept', () => {
    const r = parseCodexLogin({ code: 0, out: 'Logged in using an API key - sk-proj-abc***wxyz\n' });
    expect(r).toEqual({ signedIn: true, detail: 'Logged in using an API key', key: true });
    expect(JSON.stringify(r)).not.toContain('sk-');
  });
  it('Codex: a ChatGPT sign-in drops CODEX_API_KEY from the environment; an API-key sign-in is a key either way; signed out stays signed out', () => {
    const plan = parseCodexLogin({ code: 0, out: 'Logged in using ChatGPT\n' });
    const key = parseCodexLogin({ code: 0, out: 'Logged in using an API key - sk-***\n' });
    expect(codexAuthOf([], plan)).toEqual({ signedIn: true, detail: 'Logged in using ChatGPT' });
    expect(codexAuthOf(['CODEX_API_KEY'], plan)).toEqual({ signedIn: true, detail: 'Logged in using ChatGPT', dropEnv: ['CODEX_API_KEY'] });
    expect(codexAuthOf([], key)).toMatchObject({ keyLogin: true });
    expect(codexAuthOf(['CODEX_API_KEY'], key)).toMatchObject({ keyEnv: ['CODEX_API_KEY'] });
    expect(codexAuthOf(['CODEX_API_KEY'], parseCodexLogin(null))).toEqual({ signedIn: null, detail: null, keyEnv: ['CODEX_API_KEY'] });   // it could not say: the key is asked about
    expect(codexAuthOf([], parseCodexLogin(null))).toEqual({ signedIn: null, detail: null });
    expect(codexAuthOf(['CODEX_API_KEY'], parseCodexLogin({ code: 1, out: 'Not logged in\n' }))).toEqual({ signedIn: false, detail: null });
  });
  it('the codex command drops the named variables, and leaves the environment alone otherwise', () => {
    const o = { exe: '/bin/codex', entry, workDir: '/tmp/w', lastMessagePath: '/tmp/w/last.txt', task: 't' };
    expect(codexTaskCommand({ ...o, dropEnv: ['CODEX_API_KEY'] }).unsetEnv).toEqual(['CODEX_API_KEY']);
    expect(codexTaskCommand(o).unsetEnv).toBeUndefined();
  });

  describe('clawdcursor task', () => {
    const run = async (keyGate: { isTTY: boolean; ask?: () => Promise<string>; env?: NodeJS.ProcessEnv }, status: CliStatus = { ...onEnvKey, exe: path.join(os.tmpdir(), 'no-such-claude-binary') }) => {
      const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'task-key-'));
      const lines: string[] = [];
      try {
        const r = await runTask({ task: 'open notepad', with: status.id }, { coreVersion: '0', coreEntry: '/c/cli.js', node: 'node', dataDir },
          { out: l => lines.push(l), color: false, keyGate: { env: {}, ...keyGate }, detect: { claude: async () => status, codex: async () => status } });
        return { r, lines, files: fs.readdirSync(dataDir) };
      } finally { fs.rmSync(dataDir, { recursive: true, force: true }); }
    };
    it('with no terminal it does not start: no run id, no run log, nothing spawned', async () => {
      const { r, lines, files } = await run({ isTTY: false });
      expect(r).toMatchObject({ exitCode: 1, runId: null, runFile: null, reason: 'not run: it would have been billed to an API key' });
      expect(lines).toHaveLength(1);
      expect(lines[0]).toMatch(/^Claude Code is not signed in to a plan\. It would run on ANTHROPIC_API_KEY from the environment\. Nothing was run/);
      expect(files).toEqual([]);
    });
    it('in a terminal, "2" stops it the same way; Codex on an API key too', async () => {
      expect((await run({ isTTY: true, ask: async () => '2' })).r).toMatchObject({ exitCode: 1, runId: null });
      const codex = await run({ isTTY: false }, cli('codex', { keyLogin: true }));
      expect(codex.r).toMatchObject({ exitCode: 1, runId: null });
      expect(codex.files).toEqual([]);
    });
    it('in a terminal, "key" uses the key and goes on to the run (here the binary does not exist, so the run itself fails)', async () => {
      const { r, lines } = await run({ isTTY: true, ask: async () => 'key' });
      expect(lines.some(l => l.startsWith('Using the key'))).toBe(true);
      expect(r.runId).not.toBeNull();
    });
  });
});
