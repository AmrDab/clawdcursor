import { describe, it, expect, vi } from 'vitest';
import { EventEmitter } from 'events';
import { PassThrough } from 'stream';
import * as fs from 'fs';
import * as path from 'path';

vi.mock('../src/hosts', async importOriginal => ({ ...(await importOriginal<typeof import('../src/hosts')>()), killTree: vi.fn() }));
import { killTree } from '../src/hosts';
import { openInDefaultApp, reviewCommand, startReview } from '../src/voice/review';

const flag = (args: string[], name: string) => args[args.indexOf(name) + 1];
function fakeChild() {
  const child = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(), pid: 77 });
  const written: string[] = [];
  child.stdin.on('data', d => written.push(String(d)));
  return { child, written };
}
const tick = () => new Promise(r => setImmediate(r));

describe('the review command: the agent CLI with no MCP server and no tools', () => {
  const o = { exe: '/bin/x', prompt: 'the summary', workDir: '/tmp/w', lastMessagePath: '/tmp/w/l.txt' };
  it('Claude Code: plain -p on stdin, no tools, only an MCP config of none, none of the person\'s settings', () => {
    const c = reviewCommand('claude', { ...o, model: 'sonnet' });
    expect(c.args.slice(0, 3)).toEqual(['-p', '--output-format', 'text']);
    expect(c.args).toContain('--strict-mcp-config');
    expect(c.args).not.toContain('--mcp-config');
    expect(flag(c.args, '--tools')).toBe('');
    expect(flag(c.args, '--setting-sources')).toBe('');
    expect(c.args).toContain('--no-session-persistence');
    expect(flag(c.args, '--model')).toBe('sonnet');
    expect(c.stdin).toBe('the summary');
  });
  it('Codex: exec in an empty folder, nothing of the owner\'s config, read-only, no server, the last message in a file', () => {
    const c = reviewCommand('codex', o);
    expect(c.args[0]).toBe('exec');
    expect(c.args).toContain('--ignore-user-config');
    expect(c.args).toContain('shell_tool');
    expect(flag(c.args, '--sandbox')).toBe('read-only');
    expect(flag(c.args, '--cd')).toBe('/tmp/w');
    expect(flag(c.args, '--output-last-message')).toBe('/tmp/w/l.txt');
    expect(c.args.join(' ')).not.toMatch(/mcp_servers/);
    expect(c.args.at(-1)).toBe('-');
    expect(c.stdin).toBe('the summary');
  });
});

describe('startReview', () => {
  const make = (which: 'claude' | 'codex', timeoutMs?: number) => {
    const made: ReturnType<typeof fakeChild>[] = [];
    const spawn = vi.fn((..._a: unknown[]) => { const f = fakeChild(); made.push(f); return f.child as never; });
    const r = startReview(which, { exe: '/bin/x', prompt: 'p', spawn: spawn as never, timeoutMs });
    return { r, made, spawn };
  };
  it('Claude: the sentence from stdout; the prompt goes in on stdin; the folder is empty and removed', async () => {
    const { r, made, spawn } = make('claude');
    await tick();
    const cwd = (spawn.mock.calls[0] as unknown as [string, string[], { cwd: string }])[2].cwd;
    expect(fs.readdirSync(cwd)).toEqual([]);
    made[0].child.stdout.write("That took three tries; next time I'll send every line in one batch.\n");
    made[0].child.emit('close', 0);
    expect(await r.done).toBe("That took three tries; next time I'll send every line in one batch.");
    expect(made[0].written.join('')).toBe('p');
    expect(fs.existsSync(cwd)).toBe(false);
  });
  it('Codex: the sentence from the last-message file', async () => {
    const { r, made, spawn } = make('codex');
    await tick();
    const cwd = (spawn.mock.calls[0] as unknown as [string, string[], { cwd: string }])[2].cwd;
    fs.writeFileSync(path.join(cwd, 'last-message.txt'), 'Next time I will click by name, not by position.\n');
    made[0].child.emit('close', 0);
    expect(await r.done).toBe('Next time I will click by name, not by position.');
  });
  it('a failed exit, or no sentence, gives null', async () => {
    const a = make('claude'); await tick();
    a.made[0].child.emit('close', 1);
    expect(await a.r.done).toBeNull();
    const b = make('claude'); await tick();
    b.made[0].child.stdout.write('ok\n'); b.made[0].child.emit('close', 0);
    expect(await b.r.done).toBeNull();
  });
  it('30 s at most (here shortened): the process is killed and it gives null', async () => {
    vi.mocked(killTree).mockClear();
    const { r } = make('claude', 20);
    expect(await r.done).toBeNull();
    expect(killTree).toHaveBeenCalledWith(77);
  });
  it('cancel ends it now', async () => {
    vi.mocked(killTree).mockClear();
    const { r } = make('claude');
    await tick();
    r.cancel();
    expect(await r.done).toBeNull();
    expect(killTree).toHaveBeenCalled();
  });
});

describe('openInDefaultApp', () => {
  const calls: { cmd: string; args: string[] }[] = [];
  const run = ((cmd: string, args: string[]) => { calls.push({ cmd, args }); return Object.assign(new EventEmitter(), { unref() {} }); }) as never;
  it('Windows: rundll32 by absolute path, never cmd.exe, so & ^ % in the path are not read as commands', () => {
    calls.length = 0;
    openInDefaultApp('C:\\Users\\A&B\\.clawdcursor\\realtime\\lessons.md', 'win32', run);
    expect(calls[0].cmd).toMatch(/[\\/]System32[\\/]rundll32\.exe$/i);
    expect(calls[0].args).toEqual(['url.dll,FileProtocolHandler', 'C:\\Users\\A&B\\.clawdcursor\\realtime\\lessons.md']);
  });
  it('macOS open, Linux xdg-open, the file as one argument', () => {
    calls.length = 0;
    openInDefaultApp('/home/a b/lessons.md', 'darwin', run);
    openInDefaultApp('/home/a b/lessons.md', 'linux', run);
    expect(calls).toEqual([{ cmd: 'open', args: ['/home/a b/lessons.md'] }, { cmd: 'xdg-open', args: ['/home/a b/lessons.md'] }]);
  });
});

describe('the review runs on the sign-in, as the agent does', () => {
  it('a key that would take the place of the sign-in is not in its environment; without that it is left alone', async () => {
    vi.stubEnv('CLAUDECODE', '');
    vi.stubEnv('ANTHROPIC_API_KEY', 'test-key');
    try {
      const envs: (NodeJS.ProcessEnv | undefined)[] = [];
      const spawn = vi.fn((_c: string, _a: string[], o: { env?: NodeJS.ProcessEnv }) => { envs.push(o.env); return fakeChild().child as never; });
      startReview('claude', { exe: '/bin/claude', prompt: 'p', spawn: spawn as never, dropEnv: ['ANTHROPIC_API_KEY'] }).cancel();
      startReview('claude', { exe: '/bin/claude', prompt: 'p', spawn: spawn as never }).cancel();
      expect(envs[0]).not.toHaveProperty('ANTHROPIC_API_KEY');
      expect(envs[1]?.ANTHROPIC_API_KEY).toBe('test-key');
    } finally { vi.unstubAllEnvs(); }
  });
});
