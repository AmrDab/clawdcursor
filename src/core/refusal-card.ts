/**
 * Steps only the user can do, asked on the pause card by the SERVER.
 *
 * A tool call can end in a refusal that nothing the agent does will clear: macOS secure input (the user is in a password
 * field), a system dialog holding the keyboard, a locked screen. The result codes
 * already name each of them (result-codes.ts), and a model that has to follow a `next:` line to ask the user may instead
 * answer in its own chat, where the user (watching the screen) never sees it. So the server opens the card itself, waits a
 * bounded time, and returns the user's answer in the same result, next to the refusal it explains.
 *
 * Not for CAPTURE_DENIED (a pending card refuses every call that is not pause-safe, reads included, so it would take the
 * tree tools a Mac without Screen Recording still has; its `next:` hint stays), USER_ACTIVE or PAUSED (the user already has the desktop), STOPPED, CLIPBOARD_HELD (the agent can type another
 * way) or DANGEROUS_KEY (the card text is the agent's to write).
 */

import { pauseGate, pauseCallSignal } from './pause-gate';
import { fenceActive } from './fence';
import { foreignOverlayState } from './overlay-state';
import { classifyResult, isJsonText, type ResultCode } from './result-codes';
import { timeWait } from './observability/steps';

/** How long the server waits for the answer: under common 60 s MCP client timeouts, like pause_for_user's default. */
export const REFUSAL_WAIT_MS = 45_000;

const normMessage = (s: string) => s.replace(/\s+/g, ' ').trim().toLowerCase();

/** The card text for a refusal only the user can clear, written by the server; null for every other result. */
export function refusalCardMessage(code: ResultCode | undefined, text: string): string | null {
  switch (code) {
    case 'SECURE_INPUT': {
      const app = /held by ([^,)\n]{1,60}), pid \d+\)/.exec(text)?.[1]?.trim();
      return `Leave the password field${app ? ` in ${app}` : ''}, then click Resume`;
    }
    case 'KEYBOARD_OWNED': return 'Close the system dialog that has the keyboard, then click Resume';
    case 'SCREEN_LOCKED': return 'Unlock the screen, then click Resume';
    default: return null;
  }
}

const q = (t: string) => JSON.stringify(t);

/**
 * If this error result is a refusal only the user can clear, open the card and return what to add to the result (what
 * the user answered, or how to keep waiting); null when nothing was asked. Never opens a second card, and none under the
 * test fence or without an overlay. `waitMs`: what is left of the call's time, so call plus card stay under a host's
 * 60 s call limit.
 */
export async function askForRefusal(text: string, isError: boolean, waitMs = REFUSAL_WAIT_MS): Promise<string | null> {
  if (!isError || isJsonText(text)) return null;
  const message = refusalCardMessage(classifyResult(text, true, false, 'mcp')?.code, text);
  if (!message || fenceActive() || !(await pauseGate.whenAvailable())) return null;
  const key = `mcp:${normMessage(message)}`;
  // Another card (ours, or another process's) is on screen: this one is not shown over it.
  if ((pauseGate.current() || foreignOverlayState().paused) && !pauseGate.continues(key)) return null;

  const queued = new AbortController();
  const detach = new AbortController();
  const hostCancel = pauseCallSignal();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const r = await timeWait(() => Promise.race([
    pauseGate.requestWithReply({ message, key }, { signal: queued.signal, detach: detach.signal }),
    new Promise<null>(res => {
      const stop = () => { detach.abort(); res(null); };
      timer = setTimeout(stop, Math.max(1_000, Math.min(waitMs, REFUSAL_WAIT_MS)));
      if (hostCancel?.aborted) stop(); else hostCancel?.addEventListener('abort', stop, { once: true });
    }),
  ]));
  clearTimeout(timer);
  detach.abort();
  const asked = `clawdcursor (the server, not you) asked the user on the card: ${q(message)}.`;
  if (r === null) {
    if (!pauseGate.continues(key)) { queued.abort(); return null; }   // still queued behind another pause: never shown
    pauseGate.markWaiting(key);
    return `${asked} They have not answered yet; still on screen: call system pause_for_user with message ${q(message)} to keep waiting. Then retry the step that was refused.`;
  }
  pauseGate.forget(key);
  const retry = ' The step above was refused before they answered: retry it now.';
  switch (r.outcome) {
    case 'replied': return `${asked} They answered: ${q(r.reply ?? r.choice ?? '')}.${retry}`;
    case 'resumed': return `${asked} They clicked Resume.${retry}`;
    case 'resumed_unverified': return `${asked} It was resumed by an AI (resume_task), not by the user: check the screen before retrying.`;
    case 'ended': return `${asked} They clicked End task: stop the task and report back.`;
    default: return `${asked} Nobody answered it. Stop and report back.`;
  }
}
