/**
 * A write to our own stdout or stderr never crashes the process (surface/stdio-guard.ts). The host closing its end of the
 * pipe made the next write fail with EPIPE as a stream 'error' with no listener: an uncaught exception, reported as a crash
 * on every version since 2.0. The real pipes are covered by tests/mcp-orphan-teardown.system.test.ts.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { EventEmitter } from 'events';
import * as fs from 'fs';
import * as path from 'path';
import { guardStdio, onStdioLost, stdioLostReason } from '../surface/stdio-guard';
import { toEvent } from '../core/observability/telemetry';

const errno = (code: string) => Object.assign(new Error(`write ${code} C:\\Users\\someone\\secret`), { code });
const streams = () => {
  const stdout = new EventEmitter();
  const stderr = new EventEmitter();
  return { stdout, stderr, list: [['stdout', stdout], ['stderr', stderr]] as NonNullable<Parameters<typeof guardStdio>[0]> };
};

afterEach(() => onStdioLost(null));

describe('stdio guard', () => {
  it('an unguarded stream turns EPIPE into a throw: the bug', () => {
    expect(() => new EventEmitter().emit('error', errno('EPIPE'))).toThrow(/EPIPE/);
  });

  for (const code of ['EPIPE', 'ERR_STREAM_DESTROYED', 'ERR_STREAM_WRITE_AFTER_END', 'EOF', 'ECONNRESET']) {
    it(`${code} on stderr at start-up (no exit routine yet): no throw, one quiet exit 0`, () => {
      const s = streams();
      const exit = vi.fn();
      guardStdio(s.list, exit);
      expect(() => s.stderr.emit('error', errno(code))).not.toThrow();
      // Every later write to the dead stream fails again.
      s.stderr.emit('error', errno(code));
      s.stdout.emit('error', errno(code));
      expect(exit.mock.calls).toEqual([[0]]);
    });
  }

  it('an error that is not a closed pipe is still no crash; it exits 1', () => {
    const s = streams();
    const exit = vi.fn();
    guardStdio(s.list, exit);
    s.stdout.emit('error', errno('ENOSPC'));
    expect(exit.mock.calls).toEqual([[1]]);
  });

  it('with an exit routine registered, the stream loss goes through it with a reason, and never exits on its own', () => {
    const s = streams();
    const exit = vi.fn();
    const routine = vi.fn();
    guardStdio(s.list, exit);
    onStdioLost(routine);
    s.stderr.emit('error', errno('EPIPE'));
    s.stdout.emit('error', errno('EPIPE'));
    expect(routine.mock.calls).toEqual([
      ['the host closed the connection (stderr closed: EPIPE)'],
      ['the host closed the connection (stdout closed: EPIPE)'],
    ]);
    expect(exit).not.toHaveBeenCalled();
  });

  it('an exit routine that throws does not bring the crash back', () => {
    const s = streams();
    const exit = vi.fn();
    guardStdio(s.list, exit);
    onStdioLost(() => { throw new Error('broken'); });
    expect(() => s.stderr.emit('error', errno('EPIPE'))).not.toThrow();
    expect(exit.mock.calls).toEqual([[0]]);
  });

  it('a stream is guarded once however often it is asked for', () => {
    const s = streams();
    guardStdio(s.list, vi.fn());
    guardStdio(s.list, vi.fn());
    expect(s.stderr.listenerCount('error')).toBe(1);
  });

  it('the reason holds the stream and the code only, never the message', () => {
    expect(stdioLostReason('stderr', errno('EPIPE'))).toBe('the host closed the connection (stderr closed: EPIPE)');
    expect(stdioLostReason('stdout', errno('EAGAIN'))).toBe('stdout error: EAGAIN');
    expect(stdioLostReason('stdout', Object.assign(new Error('x'), { code: 'C:\\Users\\someone' }))).toBe('stdout error: unknown');
    expect(stdioLostReason('stdout', null)).toBe('stdout error: unknown');
  });

  it('an exit that cut a call off is reported as exit / host_closed, not as a crash', () => {
    const reason = stdioLostReason('stderr', errno('EPIPE'));
    expect(toEvent('mcp.exit', { reason, cutOff: { tool: 'batch', ranMs: 5 } })).toMatchObject({ event: 'exit', reason: 'host_closed' });
    expect(toEvent('mcp.exit', { reason })).toBeNull();   // nothing was running: not a bug, nothing is sent
  });
});

describe('stdio guard: where it is wired', () => {
  const src = (f: string) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');

  it('the CLI guards its stdio for every command', () => {
    expect(src('surface/cli.ts')).toMatch(/^guardStdio\(\);$/m);
  });

  it('the stdio server has its exit routine registered before its first line is written', () => {
    const s = src('surface/serve.ts');
    const stdio = s.slice(s.indexOf('async function serveStdio'), s.indexOf('async function serveHttp'));
    const registered = stdio.indexOf('onStdioLost(exit)');
    expect(registered).toBeGreaterThan(0);
    for (const write of ['console.log(', 'process.stderr.write(']) expect(stdio.indexOf(write)).toBeGreaterThan(registered);
    // Before the session log exists the routine writes the exit line itself; after, the session log does.
    expect(stdio).toMatch(/let endSessions = \(reason: string\): void => \{ logger\.info\('mcp\.exit', \{ reason, pid: process\.pid \}\); \};/);
    expect(stdio).toMatch(/endSessions = reason => sessionLog\.end\(reason\);/);
  });

  it('the daemon registers its exit routine too', () => {
    const s = src('surface/serve.ts');
    expect(s.slice(s.indexOf('async function serveHttp'))).toMatch(/const exit = exitRoutine\(endAllSessions,[^\n]*\n[^\n]*\n\s*onStdioLost\(exit\);/);
  });

  it('every write to a child process\'s stdin has an error listener on that stdin (a child that exited first is EPIPE)', () => {
    // Long-lived children are written to far from where they are started: the listener is put on at the spawn.
    const AT_SPAWN: Record<string, RegExp> = {
      'platform/ps-runner.ts': /this\.proc = proc;\n[^\n]*\n\s*proc\.stdin!\.on\('error'/,
      'core/banner.ts': /child\.stdin\?\.on\?\.\('error'[\s\S]*child\.stdin\?\.on\?\.\('error'[\s\S]*child\.stdin\?\.on\?\.\('error'/,
    };
    const files: string[] = [];
    const walk = (dir: string) => {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        if (e.isDirectory()) { if (e.name !== '__tests__') walk(path.join(dir, e.name)); }
        else if (e.name.endsWith('.ts')) files.push(path.join(dir, e.name));
      }
    };
    walk(path.join(__dirname, '..'));
    const unguarded: string[] = [];
    let sites = 0;
    for (const f of files) {
      const rel = path.relative(path.join(__dirname, '..'), f).replace(/\\/g, '/');
      const text = fs.readFileSync(f, 'utf8');
      const lines = text.split('\n');
      lines.forEach((line, i) => {
        if (!/\bstdin\b[?!]?\.(write|end)\(/.test(line) || /process\.stdin/.test(line)) return;
        sites++;
        const near = lines.slice(Math.max(0, i - 8), i).some(l => /\bstdin\b[?!]?\.on\??\.?\(\s*'error'/.test(l));
        if (!near && !AT_SPAWN[rel]?.test(text)) unguarded.push(`${rel}:${i + 1}`);
      });
    }
    expect(sites).toBeGreaterThan(10);   // the scan still finds the writes
    expect(unguarded).toEqual([]);
  });
});
