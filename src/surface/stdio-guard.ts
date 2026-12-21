/**
 * A write to our own stdout or stderr never crashes the process.
 *
 * When whoever reads our output is gone (an MCP host that closed the connection, `clawdcursor logs | head`), a write fails
 * with EPIPE. The stream reports it as an asynchronous 'error' event, and with no listener that is an uncaught exception:
 * the process was exiting anyway, but it exited as a crash (exit 1, a crash report), and the exit routine was cut short
 * (the agent's browser was left open). Seen on every version since 2.0, at start-up and at the stdin-EOF exit.
 *
 * guardStdio() puts one listener on each stream. A lost stream means the reader is gone, so the process exits: through the
 * exit routine its mode registered (onStdioLost: the MCP server and the daemon, whose session logs get the reason), or
 * with none at once and quietly. Every later write to the dead stream fails the same way and lands here again; the exit
 * runs once.
 */
import { spoolBeforeExit } from '../core/observability/telemetry';

/** The reader closed its end, or the stream is already shut: nothing is wrong with this process. */
const CLOSED = new Set(['EPIPE', 'EOF', 'ECONNRESET', 'ENOTCONN', 'ERR_STREAM_DESTROYED', 'ERR_STREAM_WRITE_AFTER_END', 'ERR_SOCKET_CLOSED']);

export type StdioName = 'stdout' | 'stderr';
interface ErrorSource { on(event: 'error', listener: (err: unknown) => void): unknown }

/** The exit reason for a lost stream. Only the stream's name and the error code: a message can carry a path. */
export function stdioLostReason(name: StdioName, err: unknown): string {
  const raw = (err as NodeJS.ErrnoException | null)?.code;
  const code = typeof raw === 'string' && /^[A-Z][A-Z0-9_]{1,40}$/.test(raw) ? raw : 'unknown';
  return CLOSED.has(code) ? `the host closed the connection (${name} closed: ${code})` : `${name} error: ${code}`;
}

let routine: ((reason: string) => void) | null = null;
/** The running mode's own exit routine (serve.ts). From this call on, a lost stdout or stderr exits through it. */
export function onStdioLost(exit: ((reason: string) => void) | null): void { routine = exit; }

/** With no routine registered: keep the queued reports and exit. Deferred, like the exit routine's own exit (serve.ts). */
function exitNow(code: number): void {
  try { spoolBeforeExit(); } catch { /* never block the exit */ }
  setImmediate(() => process.exit(code));
}

const guarded = new WeakSet<object>();

/** Call once at start-up, before anything is written. Safe to call again: a stream gets one listener. */
export function guardStdio(
  streams: Array<[StdioName, ErrorSource]> = [['stdout', process.stdout], ['stderr', process.stderr]],
  exit: (code: number) => void = exitNow,
): void {
  let exiting = false;
  for (const [name, stream] of streams) {
    if (guarded.has(stream)) continue;
    guarded.add(stream);
    stream.on('error', (err: unknown) => {
      const reason = stdioLostReason(name, err);
      if (routine) {
        try { routine(reason); return; } catch { /* a broken routine must not turn this back into a crash */ }
      }
      if (exiting) return;
      exiting = true;
      exit(reason.startsWith('the host closed') ? 0 : 1);
    });
  }
}
