/**
 * The review after a troubled run: ONE short call to the CLI the person already uses, with no MCP server and no tools, in an empty
 * folder, and nothing from the person's settings (the same isolation flags as the agent, hosts.ts). It returns one sentence
 * (learn.ts sentenceOf). Claude Code: `claude -p` with the prompt on stdin and plain text out. Codex: `codex exec` with the prompt
 * on stdin and the last message read from a file. 30 s at most; cancel() ends it now.
 */
import type { ChildProcess } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { CLAUDE_ISOLATION, CODEX_ISOLATION, hostSessionEnv, killTree, start, system32, type CliCommand } from '../hosts';
import { removeDir, type Spawn } from './agent';
import { sentenceOf } from './learn';

export const REVIEW_TIMEOUT_MS = 30_000;

export function reviewCommand(which: 'claude' | 'codex', o: { exe: string; model?: string; prompt: string; workDir: string; lastMessagePath: string; dropEnv?: string[] }): CliCommand {
  if (which === 'claude') {
    return {
      unsetEnv: [...hostSessionEnv(), ...(o.dropEnv ?? [])], cmd: o.exe,   // on the sign-in, as the agent is (detect.ts dropEnv)
      args: ['-p', '--output-format', 'text', ...CLAUDE_ISOLATION, '--setting-sources', '', '--permission-mode', 'dontAsk', ...(o.model ? ['--model', o.model] : [])],
      stdin: o.prompt,
    };
  }
  return {
    cmd: o.exe, ...(o.dropEnv?.length ? { unsetEnv: o.dropEnv } : {}),
    args: ['exec', ...CODEX_ISOLATION, ...(o.model ? ['--model', o.model] : []), '--cd', o.workDir, '--output-last-message', o.lastMessagePath, '-'],
    stdin: o.prompt,
  };
}

export interface Review { done: Promise<string | null>; cancel(): void }

export function startReview(which: 'claude' | 'codex', o: { exe: string; model?: string; prompt: string; timeoutMs?: number; spawn?: Spawn; dropEnv?: string[] }): Review {
  let child: ChildProcess | null = null;
  let finish: (s: string | null) => void = () => {};
  const done = new Promise<string | null>(r => { finish = r; });
  let workDir: string | null = null;
  let cancelFn: () => void = () => {};
  try {
    workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'clawdcursor-review-'));
    const lastMessagePath = path.join(workDir, 'last-message.txt');
    const c = reviewCommand(which, { ...o, workDir, lastMessagePath });
    const env: NodeJS.ProcessEnv = { ...process.env, ...c.env };
    for (const k of c.unsetEnv ?? []) delete env[k];
    let out = '';
    const dir = workDir;
    const end = (s: string | null) => { clearTimeout(timer); if (child) killTree(child.pid); removeDir(dir); finish(s); };
    const timer = setTimeout(() => end(null), o.timeoutMs ?? REVIEW_TIMEOUT_MS);
    timer.unref?.();
    child = (o.spawn ?? start)(c.cmd, c.args, { cwd: workDir, env, stdio: ['pipe', 'pipe', 'ignore'] });
    child.stdout!.on('data', (d: Buffer) => { out = (out + d.toString('utf8')).slice(-4000); });
    child.stdin!.on('error', () => { /* exited early */ });
    child.once('error', () => end(null));
    child.once('close', code => {
      let text = out;
      if (which === 'codex') { try { text = fs.readFileSync(path.join(dir, 'last-message.txt'), 'utf8') || out; } catch { /* no file */ } }
      end(code === 0 ? sentenceOf(text) : null);
    });
    child.stdin!.end(c.stdin ?? '');
    cancelFn = () => end(null);
  } catch { if (workDir) removeDir(workDir); finish(null); }
  return { done, cancel: () => cancelFn() };
}

/** Open a file in the person's default app (the menu's Lessons row). Never through a shell. */
export function openInDefaultApp(file: string, platform: string = process.platform, run: typeof start = start): void {
  // Windows: rundll32, never cmd.exe, which would read & ^ % in the path (a user folder named A&B) as commands.
  const [cmd, args] = platform === 'win32' ? [system32('rundll32.exe'), ['url.dll,FileProtocolHandler', file]] : platform === 'darwin' ? ['open', [file]] : ['xdg-open', [file]];
  try {
    const c = run(cmd as string, args as string[], { stdio: 'ignore' });
    c.once('error', () => { /* no opener: nothing to do */ });
    c.unref();
  } catch { /* the same */ }
}
