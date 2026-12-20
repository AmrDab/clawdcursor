/**
 * Who has control of the desktop — the agent, or the user who stopped it (#294).
 *
 * Found live (2026-10-28): a batch [wait 30 s → key ctrl+l → type url↵] kept going after the user stopped clawdcursor and
 * switched apps; the keys and the URL landed in the Claude app and every step said ok. Two causes:
 *  - "stop" was not a state. The pill's double-click ended the stdio server, the host started a fresh one on the agent's
 *    next call, and that one knew nothing of the stop.
 *  - input went to whatever window was in front. Nothing checked that it was still the one the agent was working in.
 *
 * So:
 *  - STOPPED is a file shared by every clawdcursor process, set by any stop (the pill, `clawdcursor stop`, the daemon's
 *    /stop) and outliving a restart. While it is set, own-ui-guard refuses every call except asking the user, and every act
 *    in the input layers is refused (pointer-guard.ts). Only the user's Resume on a pause prompt, `clawdcursor resume` or
 *    starting the daemon clears it. An agent confined to the tools cannot; one with a shell of its own is not confined.
 *  - every synthetic key, type, click, drag and scroll is refused when the window in front is not the one the agent was
 *    working in. A change right after the agent's own focus-moving input (a click, Return, a shortcut) or focus call is
 *    its own doing; a change after a gap — a wait, a pause between calls — is the user's.
 */
import { readFront } from '../platform/front-read';
import { AsyncLocalStorage } from 'async_hooks';
import { fenceActive, fenceCheck, fenceInput, isFenceRefusal } from './fence';
import { freshHostedAppOf, isFrameHost } from '../platform/frame-host';
import { appLabel } from './app-label';
import * as fs from 'fs';
import { quoteScreenText } from './untrusted-screen-content';
import * as path from 'path';
import { DATA_DIR } from '../paths';
import { HANDOFF_SLACK_MS, handoffAt } from './handoff';
import { logger } from './observability/logger';
import { setInputGuard, setAfterOwnInput, isOwnUiPid, ownInputAt, gestureInProgress, type WindowQuery } from '../platform/pointer-guard';
import { inForegroundBurst, setUserTurns } from '../platform/foreground-burst';
import { windowTextIncludes } from '../platform/window-text';
import { getTarget, setTarget, clearTarget, resetTarget, type TargetWindow } from './target-window';
import { aiHostKind, sameApp } from './ai-hosts';

// The real data dir. Test code switches it off with __useTestDoublesForTests(): tests must not write into the user's real data dir.
let dir: string | null = DATA_DIR;
const stopFile = () => (dir ? path.join(dir, 'stopped.json') : null);
/** Only where the stop file cannot be written: then this process at least stays stopped. Otherwise the file is the truth. */
let stoppedHere = false;

export function __setControlDirForTests(d: string | null): void { dir = d; stoppedHere = false; heldHere = null; resumedAt = 0; pillHeld = false; ownBase = Promise.resolve(null); resetBinding(); }

/** The user took control back. Every clawdcursor process sees it; it survives a restart. */
export function stopControl(by: string): void {
  logger.warn('control.stop', { by, pid: process.pid });
  const file = stopFile();
  if (!file || !dir) stoppedHere = true;
  else {
    try {
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(file, JSON.stringify({ by, pid: process.pid, at: Date.now() }));
    } catch { stoppedHere = true; }
  }
  // A stop ends a hold: the waiting acts are refused as stopped now.
  const wasHeld = isHeld();
  dropHold();
  if (wasHeld || pillHeld) tell('resumed');
}

/** Read on every call, never cached: another process's stop, or resume, must reach this one at once. */
export function isStopped(): boolean {
  if (stoppedHere) return true;
  const file = stopFile();
  return !!file && fs.existsSync(file);
}

/**
 * Only the user gives control back: a Resume click on a pause prompt, `clawdcursor resume`, or starting the daemon. The
 * window binding is kept: if the user left another app in front, the agent's next input is refused until it focuses its own.
 * It ends a hold too (the pill's Pause).
 */
export function resumeControl(by: string): void {
  logger.info('control.resume', { by, pid: process.pid });
  stoppedHere = false;
  const file = stopFile();
  if (file) { try { fs.rmSync(file, { force: true }); } catch { /* gone */ } }
  releaseHold(by);
}

/** `clawdcursor resume`: ends a stop and a hold, whichever is set. False when there was neither. */
export function giveControlBack(by: string): boolean {
  if (!isStopped() && !isHeld()) return false;
  resumeControl(by);
  return true;
}

// The tool's own name, not one surface's call syntax: tool text is renamed per surface (compact.ts toCompactNames), and a
// literal `system {"action":"pause_for_user"}` came out mangled inside a batch step on the real Mac. The exact call is in the
// result line's `next` (result-codes.ts STOPPED).
export const STOPPED_TEXT =
  'stopped by the user — they took control back, and nothing runs until they give it back. Do not retry. ' +
  'To ask for it, call pause_for_user with a message saying what you want to do next: their Resume click gives control back.';

/**
 * A call its host cancelled (found live 2026-12-20). Realtime stopped a request and killed its agent, but the agent's batch
 * was already here, waiting on the pill's Pause: the Resume let it go on, for a request the person had cancelled. Killing a
 * host does not end the call it sent; the host's cancel does (MCP notifications/cancelled, and realtime's bridge sends it
 * when the agent goes away). So a cancelled call never acts again: every act, every wait for the user and every step of a
 * batch checks it where it checks the user's Stop. Only that call ends: no other call, session or process is touched.
 */
export const CANCELLED_TEXT =
  'cancelled: this call was stopped with its request, and nothing more was sent. Do not retry.';

/** Was the tool call being handled cancelled by its host? False outside a call. */
export function callCancelled(): boolean {
  return callBudget.getStore()?.signal?.aborted === true;
}

/** Why a wait was cut short (sleepUnlessStopped): the call was cancelled, or the user stopped clawdcursor. */
export function stoppedText(): string {
  return callCancelled() ? CANCELLED_TEXT : STOPPED_TEXT;
}

/** Sleep that ends early when the user stops clawdcursor, or the host cancels the call. True when it was cut short. */
export async function sleepUnlessStopped(ms: number): Promise<boolean> {
  settle();
  const end = Date.now() + ms;
  for (;;) {
    if (isStopped() || callCancelled()) return true;
    const left = end - Date.now();
    if (left <= 0) return false;
    await new Promise(r => setTimeout(r, Math.min(left, 250)));
  }
}

// ── The user's turn (owner, 2026-11-18) ──
//
// Real input (a key, a click, a drag, a move, a focus, a launch: anything that takes the user's mouse, keyboard or front
// window) waits until the user is idle: the agent never moves the mouse or types while their hands are on it. When they
// take over (busy when the agent wants to start, or their input in the middle of a foreground burst), nothing more is
// sent, and nothing is held (owner, 2026-11-19): the call waits until they are idle and then goes on by itself. Only the
// pill's Pause holds clawdcursor, until they click Resume (or Stop). Every wait is bounded per call (`waitMs`); then the
// call returns the waiting reply and the agent calls the same step again. Reads never wait.

/**
 * idleMs: no input for this long is idle; frontQuietMs: the same, before bringing a window to the front (a focus or a
 * launch), whose window then takes the user's next keys: a pause in their typing is not enough (owner, 2026-12-08, after
 * the Mac test); waitMs: how long one call waits for the user (some hosts time a tool call out at 60 s); graceMs: input
 * this soon after the pill's Resume is the user's hand leaving it. Tests shorten them.
 */
export const turnTiming = { idleMs: 1000, frontQuietMs: 3000, waitMs: 50_000, pollMs: 200, graceMs: 1500 };
/** Only where the input clock could not be read after the agent's input: its own input ends a moment before its clock reads it. */
const OWN_SLACK_MS = 100;
/** Two reads of the same last input: equal on Windows (GetLastInputInfo's tick), within a ms or two on macOS. */
const TICK_SLACK_MS = 2;
/**
 * The OS's input clock, read right after the agent's own last input (pointer-guard.ts tells): unchanged at the next check,
 * nothing came since, so the last input was the agent's. Changed, someone else's input came after it: the user's. Exact,
 * where a time window would hide a user who keeps working through a quick run of the agent's inputs (a batch).
 */
let ownBase: Promise<number | null> = Promise.resolve(null);

/**
 * The hold is a file every clawdcursor process reads on every check, as the stop is: the Pause on one process's pill holds
 * an agent working through another. Only where the file cannot be written does this process keep it to itself.
 */
const holdFile = () => (dir ? path.join(dir, 'held.json') : null);
let heldHere: { by: string; since: number } | null = null;
const aliveProcess = (pid: number) => { try { process.kill(pid, 0); return true; } catch (e) { return (e as NodeJS.ErrnoException).code === 'EPERM'; } };
/** When the user last clicked Resume on the pill, or this process saw a hold end. */
let resumedAt = 0;
/** This process's pill was told 'held' (it offers Resume): it is told 'resumed' when the hold ends, wherever it ended. */
let pillHeld = false;

/** takeover: the user's turn, until they are idle; held: the pill's Pause, until their Resume; resumed: the agent's turn again. */
export type HoldEvent = 'takeover' | 'held' | 'resumed';
let onHold: ((e: HoldEvent) => void) | null = null;
/** The indicator (banner.ts): the pill says "Paused", shows Resume while held, and the glow is down. */
export function setOnHold(f: ((e: HoldEvent) => void) | null): void { onHold = f; }
const tell = (e: HoldEvent) => {
  if (e !== 'takeover') pillHeld = e === 'held';
  try { onHold?.(e); } catch { /* cosmetic */ }
};

/**
 * The hold now, read fresh: another process's Pause or Resume must reach this one at once. A hold whose writer process is
 * gone has no pill left to Resume it: it is removed here, so a new session never inherits it.
 */
function holdInfo(): { by: string; since: number } | null {
  if (heldHere) return heldHere;
  const file = holdFile();
  if (!file) return null;
  let raw: string;
  try { raw = fs.readFileSync(file, 'utf8'); } catch { return null; }   // no file: not held
  let h: { by?: unknown; at?: unknown; pid?: unknown };
  try { h = JSON.parse(raw); } catch { return { by: '', since: Date.now() }; }
  if (typeof h?.pid === 'number' && !aliveProcess(h.pid)) { try { fs.rmSync(file, { force: true }); } catch { /* gone */ } return null; }
  return { by: String(h?.by ?? ''), since: Number(h?.at) || Date.now() };
}

export function isHeld(): boolean { return holdInfo() !== null; }

function dropHold(): void {
  heldHere = null;
  const file = holdFile();
  if (file) { try { fs.rmSync(file, { force: true }); } catch { /* gone */ } }
}

/** The user holds clawdcursor: the pill's Pause, or a takeover they kept working through. Every act waits until releaseHold. */
export function holdControl(by: string): void {
  if (isStopped()) return;
  if (isHeld()) { if (!pillHeld) tell('held'); return; }   // held from another process: this pill offers Resume too
  const at = Date.now();
  const file = holdFile();
  if (!file || !dir) heldHere = { by, since: at };
  else {
    try {
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(file, JSON.stringify({ by, pid: process.pid, at }));
    } catch { heldHere = { by, since: at }; }
  }
  logger.info('control.hold', { by, pid: process.pid });
  tell('held');
}

/** The user's Resume on the pill: the waiting acts go on (in every process), and their click on it is not a takeover. */
export function releaseHold(by: string): void {
  // Every Resume (the pill, a pause card, the one after a Stop) is the user's click: not them using the computer, even
  // with nothing held (live 2026-11-20: the click on a pause card's Resume got the agent's next step refused).
  resumedAt = Date.now();
  if (!isHeld()) { if (pillHeld) tell('resumed'); return; }
  dropHold();
  logger.info('control.release', { by, pid: process.pid });
  tell('resumed');
}

// Not a guard refusal's "Do not retry": the agent must call the same step again, as with pause_for_user's waiting reply.
// The Pause button says "paused by the user"; a takeover is the user at work, not a Pause they pressed, and says so.
const waitedFor = (since: number) => `(waitedSec: ${Math.round((Date.now() - since) / 1000)}).`;
const NO_GIVING_UP = 'Do not end the task, give up or act some other way meanwhile ';
const heldText = (since: number) =>
  'paused by the user — they have the desktop, and nothing was sent. Waiting is normal: call the same step again to keep ' +
  `waiting; it runs the moment they click Resume on the pill. ${NO_GIVING_UP}${waitedFor(since)}`;
// A takeover holds nothing: the call only waits for the user to be idle.
const activeText = (since: number) =>
  'the user is using the computer — clawdcursor is waiting for them, and nothing was sent. Waiting is normal: call the same step again ' +
  `to keep waiting; it runs once they are idle. ${NO_GIVING_UP}${waitedFor(since)}`;

type Idle = { tick: number; idleMs: number } | null;
// Null: this OS cannot tell (Linux), and then nothing waits.
const platformIdle = async (): Promise<Idle> => {
  const { getPlatform } = await import('../platform');
  const p = await getPlatform();
  return (await p.userIdle?.()) ?? null;
};
let readIdle: () => Promise<Idle> = platformIdle;
/** Did the last idle read (before a real input) return a value? Not on Linux. Decides whether a window list is worth taking. */
let idleReadable = false;
export function __setIdleReaderForTests(f: (() => Promise<Idle>) | null): void {
  readIdle = f ?? (async () => null);
}

/**
 * Is the user idle: no input for idleMs, or none since the agent's own last input (the OS counts ours too) or since the
 * user's Resume click, with a little grace. Unreadable: idle, since it cannot be told.
 */
async function userIsIdle(quietMs = turnTiming.idleMs): Promise<boolean> {
  const i = await readIdle().catch(() => null);
  idleReadable = !!i;
  if (!i || i.idleMs >= quietMs) return true;
  const last = Date.now() - i.idleMs;   // the latest the last input can have been
  if (last <= resumedAt + turnTiming.graceMs) return true;   // the click on Resume
  const handed = handoffAt();   // `clawdcursor realtime`: the release of its own hotkey (handoff.ts); later input still counts
  if (handed && last <= handed + HANDOFF_SLACK_MS) return true;
  const base = await ownBase;
  if (base !== null) return Math.abs(i.tick - base) <= TICK_SLACK_MS;
  return last <= ownInputAt() + OWN_SLACK_MS;
}

/** Has the user been quiet long enough to bring a window to the front (turnTiming.frontQuietMs)? Unreadable: yes, as in userIsIdle. */
export function userQuietForFront(): Promise<boolean> {
  return userIsIdle(turnTiming.frontQuietMs);
}

/** No input from the user since the agent's own last input: the OS's last-input tick is still the one that input left. */
async function untouchedSinceOwnInput(): Promise<boolean> {
  const [i, base] = await Promise.all([readIdle().catch(() => null), ownBase]);
  return !!i && base !== null && Math.abs(i.tick - base) <= TICK_SLACK_MS;
}

// Real input while the user is using the computer (turn below). Starts like activeText: a guard refusal (isGuardRefusal).
const BUSY_TEXT =
  'the user is using the computer, and nothing was sent: this step needs the keyboard, the mouse or its window in front, ' +
  'and while clawdcursor works in the background the user is free to use them. Keep working in the background meanwhile: ' +
  "read and act by name with the app's processId (accessibility read_tree, invoke, set_value). A step that has no way by " +
  'name: call it again in a few seconds.';

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

/**
 * One tool call's share of waiting for the user (mcp-server.ts runs every call in it): all its waits together, a burst's
 * takeover at the start and another after an interruption included, end by waitMs from the call's start, so
 * the call returns its waiting reply before a host's 60 s limit, never acting later for a call the host gave up on.
 */
const callBudget = new AsyncLocalStorage<{ until: number; signal?: AbortSignal }>();
/** `signal`: the host's cancel signal for this call (callCancelled above). */
export function withTurnBudget<R>(fn: () => R, signal?: AbortSignal): R {
  return callBudget.run({ until: Date.now() + turnTiming.waitMs, signal }, fn);
}
const byDeadline = (until: number) => Math.min(until, callBudget.getStore()?.until ?? Infinity);

/** While held: wait, up to waitMs, for the user's Resume. Throws the waiting reply when it does not come, or STOPPED. */
async function waitWhileHeld(): Promise<void> {
  const until = byDeadline(Date.now() + turnTiming.waitMs);
  let waited = false;
  for (let h = holdInfo(); h; h = holdInfo()) {
    if (!pillHeld) tell('held');   // held from another process, or from before this one started: this pill offers Resume too
    waited = true;
    stopCheck();
    if (Date.now() >= until) throw new Error(heldText(h.since));
    await sleep(turnTiming.pollMs);
  }
  if (waited) {
    // Ended here or in another process: the Resume click is not a takeover, and this pill offers Pause again.
    resumedAt = Math.max(resumedAt, Date.now());
    if (pillHeld) tell('resumed');
  }
  stopCheck();
}

/** Wait, up to the call's budget, until the user is idle (true) or the pill's Pause holds (false). Throws the waiting reply, or STOPPED. */
async function waitUntilIdle(since: number): Promise<boolean> {
  const until = byDeadline(Date.now() + turnTiming.waitMs);
  for (;;) {
    stopCheck();
    if (isHeld()) return false;
    if (await userIsIdle()) return true;
    if (Date.now() >= until) throw new Error(activeText(since));
    await sleep(turnTiming.pollMs);
  }
}

/**
 * The user took over a foreground burst (foreground-burst.ts): busy when it wanted to start, or their input in the middle
 * of it (whose window and cursor are already theirs again). Other real input does not wait for them (turn below). Nothing is sent and nothing is held: the call waits until they are idle, then the step
 * goes on by itself (owner, 2026-11-19: no Resume click needed). Still working when the call's budget ends: the waiting
 * reply, and the agent calls the same step again. The pill's Pause meanwhile turns it into a hold. Throws the waiting
 * reply, or STOPPED.
 */
export async function takeover(): Promise<void> {
  if (!isHeld()) {
    const started = Date.now();
    tell('takeover');
    try {
      movedAt = 0;   // a window that comes up meanwhile is the user's doing, not the agent's
      if (await waitUntilIdle(started)) return;
    } finally {
      // Not held (idle again, or stopped): the agent's turn again as far as the pill goes, never "your turn" left up.
      if (!isHeld()) tell('resumed');
    }
  }
  await waitWhileHeld();
}

/**
 * Before an act: wait while held. Real input while the user is using the computer is refused at once, nothing held and the
 * pill not told (owner, 2026-11-20: "running in background" means they may use the computer, and the agent must not stall
 * waiting for them): it goes on in the background by name and calls the step again later. Not for this call's own acts
 * inside a foreground burst, which keeps its own rule (foreground-burst.ts). Not in the middle of a gesture of the agent's
 * (a button or a key it holds down): it is finished, never left pressed while the user works; its start was checked.
 * `front`: the act brings a window to the front, and needs the longer quiet (frontQuietMs).
 */
async function turn(real: boolean, front = false): Promise<void> {
  if (inForegroundBurst() || gestureInProgress()) return;
  if (isHeld()) await waitWhileHeld();
  if (real && !(await userIsIdle(front ? turnTiming.frontQuietMs : turnTiming.idleMs))) {
    movedAt = 0;   // a window that comes up meanwhile is the user's doing, not the agent's
    throw new Error(BUSY_TEXT);
  }
}

// A hold counts as busy: the burst then waits in takeover() for the Resume, and never starts under the pill's Pause.
setUserTurns({ idle: async () => !isHeld() && await userIsIdle(), takeover });
setAfterOwnInput(() => { ownBase = readIdle().then(i => i?.tick ?? null, () => null); });

// ── The window the agent is working in ──

interface Foreground { processId: number; processName: string; appName?: string; title?: string; handle?: number | string; guessed?: boolean;
  /** For the fence (fence.ts): the app a Store app's frame hosts, and where the window is. */
  hostedProcessId?: number; bounds?: { x: number; y: number; width: number; height: number };
  /** That app's process name ("CalculatorApp"): a focus by the app's own name matches it, as the Windows adapter's lookup does. */
  hostedProcessName?: string;
  /** A surface of the desktop shell, not an app's window (WindowInfo.shell): the taskbar, the tray overflow, Start. */
  shell?: boolean;
  /** Windows: the window class, and whether it is an owned window (a dialog): what tells a sibling main window from a dialog. */
  className?: string;
  owned?: boolean;
  /**
   * The process this act went to, VERIFIED when it was sent: the pid the fence allowed it by, else (no fence) the window's
   * own process, or for a Store app the process its frame hosts read fresh from the bridge. Never the display cache's
   * answer. Undefined when it could not be verified: the session log then records no process for the act.
   */
  actPid?: number }
/** undefined = not bound yet: the next input binds to whatever is in front. */
let lease: Foreground | undefined;
/** A window the agent focused or opened: bound when it is in front (activation can lag the call). */
let pending: (WindowQuery & { opened?: boolean }) | null = null;
/** The window that came to the front for `pending`: a later window of the same app is then the agent's own (its dialog). */
let pendingArrived: Foreground | undefined;
/** The window in front was brought up by the agent (window focus, open_app): it may be an AI-assistant app. */
let leaseExplicit = false;
/** The name of an app the agent launched that surfaced no window: only a window of that app is the agent's doing. */
let openedName: string | null = null;
/** When the agent's last focus-moving input or focus call ended. */
let movedAt = 0;
/** The windows open just before the agent's last focus-moving input; null when not taken (it is not on Windows/macOS) or unreadable. */
let listedBefore: ListedWindow[] | null = null;
/** The window the agent last acted in: an input, or an act by name on the window in front. A new read each time. */
let acted: Foreground | undefined;
/**
 * The window the outline goes around and the pill names: the one the agent's last input, or act by name on the window in
 * front, went to, or the one it focused or opened since. Not the lease: an act by name does not take the foreground, so it must not change what input is refused.
 */
let working: Foreground | undefined;
/**
 * The agent's windows (Plan (h)): the ones it opened, focused, worked in, or acted in by name or process. The lease above is
 * the one in front; input may also go to any other window in this set, and to no window outside it. The most recent few.
 */
const agentSet: Foreground[] = [];
const AGENT_WINDOWS_MAX = 8;
function remember(f: Foreground): void {
  if (isOwnUiPid(f.processId)) return;   // the pill, the outline: the user's controls, never a window the agent works in
  const at = agentSet.findIndex(w => sameTarget(w, f));
  const old = at >= 0 ? agentSet.splice(at, 1)[0] : undefined;
  agentSet.push({ ...f, handle: f.handle ?? old?.handle });
  if (agentSet.length > AGENT_WINDOWS_MAX) agentSet.shift();
}
/** The windows the agent has opened or worked in, oldest first. */
export function agentWindows(): readonly { processId: number; processName: string; appName?: string; handle?: number | string }[] {
  return agentSet.map(({ processId, processName, appName, handle }) => ({ processId, processName, appName, handle }));
}
/** Is this window (by handle, or by process) one of the agent's? */
export function isAgentWindow(q: { handle?: number | string; processId?: number }): boolean {
  return agentSet.some(w => (q.handle !== undefined && w.handle !== undefined && Number(w.handle) === Number(q.handle))
    || (q.processId !== undefined && (w.processId === q.processId || w.hostedProcessId === q.processId)));
}

/**
 * How long after the agent's own focus-moving input a new window in front is still its doing (a launch, a dialog, an
 * activation that lags). Past it, a change is the user's. The issue's switch came during a 30 s wait.
 */
const OWN_MOVE_MS = 5_000;
/** How long the next input waits for a window the agent just focused to come to the front. */
const FOCUS_ARRIVAL_MS = 1_000;

function resetBinding(): void { resetTarget(); lease = undefined; acted = undefined; working = undefined; pending = null; pendingArrived = undefined; movedAt = 0; listedBefore = null; leaseExplicit = false; openedName = null; agentSet.length = 0; }

const platformForeground = async (): Promise<Foreground | null> => {
  const { getPlatform } = await import('../platform');
  // Identity only: the guard reads this on every input, and the full read (UIA name, bounds) waits on a busy app's UI thread.
  const w = await readFront(await getPlatform());
  return w && w.processId ? { processId: w.processId, processName: w.processName || `pid ${w.processId}`, appName: w.appName, title: w.title || undefined, handle: w.handle, guessed: w.guessed, hostedProcessId: w.hostedProcessId, hostedProcessName: w.hostedProcessName, bounds: w.bounds, shell: w.shell, className: w.className, owned: w.owned } : null;
};
let readForeground: () => Promise<Foreground | null> = platformForeground;
type ListedWindow = { processId: number; handle?: number | string; processName: string; appName?: string; hostedProcessId?: number; hostedProcessName?: string; hostedAppName?: string };
const platformWindows = async (): Promise<ListedWindow[]> => {
  const { getPlatform } = await import('../platform');
  return (await getPlatform()).listWindows();
};
let readWindows: () => Promise<ListedWindow[]> = platformWindows;

/** For test code only (tests/vitest.setup.ts): no stop-file dir and no platform reads, so a unit test never touches the real desktop or data dir. */
export function __useTestDoublesForTests(): void {
  dir = null;
  readIdle = async () => null;
  readForeground = async () => null;
  readWindows = async () => [];
  pidAlive = () => true;   // a test's made-up pids do not run on this machine: none of them is "gone" unless a test says so
}

/** The window in front now, a fresh read; null when it cannot be read. */
export const foregroundNow = (): Promise<Foreground | null> => readForeground().catch(() => null);

/** For tests: the real reader (tests/vitest.setup.ts replaces it with one that reads nothing). */
export const __platformForegroundForTests = (): Promise<Foreground | null> => platformForeground();
export function __setForegroundReaderForTests(f: (() => Promise<Foreground | null>) | null, reset = true): void {
  if (f) readForeground = f;
  if (reset) resetBinding();
}

export function __setWindowsReaderForTests(f: () => Promise<ListedWindow[]>): void {
  readWindows = f;
  pidNames.clear();
}

// A process name is the app's to choose (macOS localizedName, a Linux WM_CLASS): quoted like any other screen text.
// A Store app is named as the app its frame hosts: "ApplicationFrameHost (pid N)" is the same words for Calculator and Settings.
const name = (f: Foreground) => f.hostedProcessId
  ? `${quoteScreenText(String(f.appName ?? f.processName ?? ''))} (pid ${f.hostedProcessId})`
  : `${quoteScreenText(String(f.processName ?? ''))} (pid ${f.processId})`;
/**
 * Are these two foreground reads the same app? By the app's own process: for a Store app that is the process its frame
 * HOSTS (frame-host.ts), because every Store app's window belongs to the one ApplicationFrameHost process. Comparing
 * the window's process alone, a switch from Calculator to Settings between two calls looked like no switch at all,
 * and the next input went to Settings. The same window handle is the same window whatever it hosts by now (an app
 * still starting has no hosted process yet).
 */
const sameTarget = (a: Foreground, b: Foreground): boolean => {
  if ((a.hostedProcessId ?? a.processId) === (b.hostedProcessId ?? b.processId)) return true;
  // Both say which app they host, and they differ: another app, even in the very same frame window (a frame can come
  // to host another app, and a handle can be reused).
  if (a.hostedProcessId !== undefined && b.hostedProcessId !== undefined) return false;
  // One of them does not know its app yet (still starting): the same window of the same process is the same window.
  return a.handle !== undefined && a.handle === b.handle && a.processId === b.processId;
};

/** Does this process still run? (A pid the OS reused for another process counts as running: the guard stays shut.) */
const osPidAlive = (pid: number): boolean => {
  try { process.kill(pid, 0); return true; } catch (e) { return (e as NodeJS.ErrnoException).code === 'EPERM'; }
};
let pidAlive = osPidAlive;
export function __setPidAliveForTests(f: (pid: number) => boolean): void { pidAlive = f; }
const appNameOf = (f: Foreground) => lower(String((f.hostedProcessId ? f.appName : f.processName) ?? ''));
/**
 * The app the agent worked in restarted (a reinstall, a crash): its process is gone and a window of the same app, under a new
 * pid, is in front (live 2026-11-19: ClippyAI restarted and every input was refused for good, while focus could not find
 * its window). Not a user switch: the old window no longer exists, and the app is the same. Another app, or a second
 * instance while the first still runs, is still refused.
 */
const restarted = (was: Foreground, now: Foreground): boolean =>
  !!appNameOf(was) && appNameOf(was) === appNameOf(now) && !pidAlive(was.hostedProcessId ?? was.processId);

/**
 * The process an act is about to go to, verified now. `decided` is the fence's own answer when there is a fence. With
 * no fence: an ordinary window is its own process (this read IS the fresh one); a Store app frame is asked about again,
 * fresh, because what `now` carries may be the display cache's.
 */
async function verifiedPid(now: Foreground, decided: number | undefined): Promise<number | undefined> {
  if (decided !== undefined) return decided;
  if (!isFrameHost(now.processName)) return now.processId;
  return (await freshHostedAppOf(now).catch(() => undefined))?.processId;
}
const lower = (s: string) => s.toLowerCase().replace(/\.(exe|app)$/, '');
// A handle is that one window: only Windows puts one in a query (on macOS a window's handle is often its pid). A Store
// app's frame also answers to the app's own names, the ones the Windows adapter found it by (frame-host.ts processNamesOf).
const matches = (q: WindowQuery, f: Foreground) =>
  (q.handle !== undefined && f.handle !== undefined && Number(f.handle) === q.handle)
  || (q.processId !== undefined && (q.processId === f.processId || q.processId === f.hostedProcessId))
  || (!!q.processName && [f.processName, ...(f.hostedProcessId ? [f.hostedProcessName, f.appName] : [])]
    .some(n => !!n && lower(n).includes(lower(q.processName!))))
  || (!!q.title && !!f.title && windowTextIncludes(f.title, q.title));

function stopCheck(): void {
  if (isStopped()) throw new Error(STOPPED_TEXT);
  if (callCancelled()) throw new Error(CANCELLED_TEXT);
}

/**
 * A read or an act by element goes to the process it names or, with none named, to the window in front. Neither may
 * be clawdcursor's own UI. The built-in pill never takes the front outside a pause (and then every call is refused,
 * own-ui-guard.ts), so the window in front is only read when a host app named its own UI (CLAWD_OWN_UI_PIDS): its
 * window is in front right after the user clicked it, and "invoke Yes" with no process would press the user's button.
 */
async function notOwnUi(processId?: number): Promise<void> {
  if (processId !== undefined) {
    if (isOwnUiPid(processId)) throw new Error(`pid ${processId} is clawdcursor's own on-screen control — it is the user's, never read or acted on. Target the app instead.`);
    return;
  }
  if (!process.env.CLAWD_OWN_UI_PIDS && !process.env.CLAWD_OWN_UI_PIDS_FILE) return;
  const now = await readForeground().catch(() => null);
  if (now && (isOwnUiPid(now.processId) || isOwnUiPid(now.hostedProcessId))) {
    throw new Error('the window in front is clawdcursor\'s own on-screen control — nothing was sent. Focus your target window first: window {"action":"focus","title":"…"}.');
  }
}

/**
 * Inside the own-move window: is this window in front the agent's doing? A window of the lease's app is (the check below
 * tells a user's click from the agent's own dialog); another app's is only when it is new. Where the OS reports the user's
 * input: no input since the agent's own. Where it does not (Linux): not among the windows listed before the agent's input.
 * A list that could not be read: yes, as before.
 */
async function ownWindow(l: Foreground, now: Foreground): Promise<boolean> {
  if (lower(l.processName) === lower(now.processName)) return true;
  if ((await readIdle().catch(() => null))) return untouchedSinceOwnInput();
  if (!listedBefore) return true;
  return !listedBefore.some(w => (now.handle !== undefined && w.handle !== undefined ? String(w.handle) === String(now.handle) : w.processId === now.processId));
}

/** Before a focus-moving input where the OS cannot report the user's input (Linux): the windows then open, to tell a new one. */
async function beforeMove(): Promise<void> {
  if (idleReadable) return;
  listedBefore = await readWindows().catch(() => null);
}

// ── The target window: one window by handle, not "any window of the app" ──
let targetAnywhere = false;
/** For tests: bind a target on any platform (the handle is a window handle only on Windows). */
export function __targetAnywhereForTests(on: boolean): void { targetAnywhere = on; }
type RestoreFront = (handle: number) => Promise<boolean>;
const platformRestore: RestoreFront = async handle => {
  const { getPlatform } = await import('../platform');
  const p = await getPlatform();
  return p.restoreForeground ? p.restoreForeground(handle) : false;
};
let restoreFront: RestoreFront = platformRestore;
export function __setRestoreForegroundForTests(f: RestoreFront | null): void { restoreFront = f ?? platformRestore; }

const handleOf = (f: { handle?: number | string }): number => { const h = Number(f.handle); return Number.isInteger(h) && h > 0 ? h : 0; };

/** The agent brought this window up (open_app, window focus): the input after it goes to THIS window, not any window of its app. */
function bindTarget(q: WindowQuery & { handle?: number | string }, now: Foreground): void {
  if ((process.platform !== 'win32' && !targetAnywhere) || now.shell) return;
  const h = q.handle !== undefined ? handleOf({ handle: q.handle }) : handleOf(now);
  if (!h) return;
  const same = handleOf(now) === h;
  const t: TargetWindow = {
    handle: h, processId: same ? now.processId : (q.processId ?? now.processId), processName: now.processName,
    hostedProcessId: same ? now.hostedProcessId : undefined, title: same ? now.title : q.title, className: same ? now.className : undefined,
  };
  setTarget(t);
}

const asForeground = (t: TargetWindow): Foreground => ({ processId: t.processId, processName: t.processName, hostedProcessId: t.hostedProcessId, handle: t.handle, title: t.title });
const describeWin = (f: { title?: string; processName?: string; processId?: number; handle?: number | string }) =>
  `${quoteScreenText(f.title || 'untitled')} (${String(f.processName ?? 'unknown').replace(/\.exe$/i, '')}, pid ${f.processId}, window ${f.handle})`;

/**
 * Is the window in front another top-level window of the target's app, one that only shares its name (a second "Untitled - Paint")?
 * Not an owned window (a dialog its own act opened) and not another class (a popup, a splash): those are the app working.
 */
function isSibling(t: TargetWindow, now: Foreground): boolean {
  const h = handleOf(now);
  if (!h || h === t.handle || now.owned || now.shell || !sameTarget(asForeground(t), now)) return false;
  return t.className ? now.className === t.className : (!!t.title && now.title === t.title);
}

/** A sibling of the target is in front: put the target back (when it still exists), else refuse, naming both. */
async function backToTarget(t: TargetWindow, now: Foreground): Promise<Foreground> {
  const listed = await readWindows().catch(() => null);
  const exists = listed ? listed.some(w => handleOf(w) === t.handle) : true;   // a list that cannot be read: try
  if (exists && await restoreFront(t.handle).catch(() => false)) {
    const again = await readForeground().catch(() => null);
    if (again && handleOf(again) === t.handle) return again;
  }
  throw new Error(
    `foreground changed: you were working in ${describeWin(t)}, but ${describeWin(now)} — another window of the same app — is in front, and ` +
    `${exists ? 'the window you were working in could not be brought back' : 'the window you were working in is gone'}. Nothing was sent. ` +
    'List the windows (window {"action":"list"}) and focus the one you mean, by its title and processId.');
}

/** One foreground read per input, before it. */
async function before(): Promise<void> {
  stopCheck();
  await turn(true);
  let now = await readForeground().catch(() => null);
  // The fence (CLAWD_FENCE_PIDS): with no foreground to check, nothing is sent.
  if (!now) await fenceInput(null);
  if (!now) return;  // this OS cannot say what is in front: nothing to compare
  // A window the agent just focused may take a moment to come up (macOS activation, a window manager).
  for (const until = Date.now() + FOCUS_ARRIVAL_MS; pending && !matches(pending, now) && Date.now() < until;) {
    await new Promise(r => setTimeout(r, 100));
    now = (await readForeground().catch(() => null)) ?? now;
  }
  const decided = await fenceInput(now);   // the pointer's own bounds are checked where it moves and presses (pointer-guard.ts)
  if (isOwnUiPid(now.processId)) throw new Error(`foreground changed: clawdcursor's own on-screen control is in front, not ${lease ? name(lease) : 'an app'} — nothing was sent. Wait for the user, then focus your window with window {"action":"focus"}.`);
  const ownMove = Date.now() - movedAt < OWN_MOVE_MS;
  let explicit = false;
  if (pending) {
    // Waited for it above: if it is still not in front, the focus did not take (or the user switched), whatever the clock says.
    // A dialog the agent's own act opened in that app (an Open box after "Attach files") is the agent's, not the user's switch.
    const ownDialog = !matches(pending, now) && !!pendingArrived && sameTarget(pendingArrived, now);
    if (!matches(pending, now) && !ownDialog) {
      throw new Error(`foreground changed: you ${pending.opened ? 'opened' : 'focused'} ${quoteScreenText(pending.processName ?? pending.title ?? (pending.processId !== undefined ? `pid ${pending.processId}` : `window ${pending.handle}`))}, but ${name(now)} is in front — nothing was sent. Focus it again.`);
    }
    pending = null;
    pendingArrived = undefined;
    explicit = !ownDialog;
  } else if (lease && !sameTarget(lease, now) && !(ownMove && await ownWindow(lease, now)) && !agentSet.some(w => sameTarget(w, now)) && !restarted(lease, now)
    // A window of the same app with no input from the user since the agent's own: its act opened it (Edge draws its Open
    // dialog in another of its processes, live 2026-11-19), not a switch of the user's. The same with a desktop-shell
    // surface on either side: a flyout (the tray overflow, Start, the notification centre) opens only on input, and what
    // comes up after an act in one (a tray icon's menu, the app it starts) is what that act opened. Neither could be
    // focused first instead: raising another window closes a flyout (live 2026-12-06, the tray could not be driven).
    && !((lower(lease.processName) === lower(now.processName) || now.shell || lease.shell) && await untouchedSinceOwnInput())) {
    throw new Error(
      `foreground changed: you were working in ${name(lease)}, but ${name(now)} is in front now — the user may have switched. ` +
      'Nothing was sent. If you meant to work there, focus it with window {"action":"focus"} first; otherwise focus your own window again.');
  }
  const tgt = getTarget();
  const front = tgt && isSibling(tgt, now) ? await backToTarget(tgt, now) : now;
  explicit = explicit || openedBy(front) || (leaseExplicit && !!lease && sameTarget(lease, front));
  await refuseAiHost(front, explicit);
  openedName = null;
  leaseExplicit = explicit;
  const at: Foreground = { ...front, actPid: await verifiedPid(front, decided) };
  lease = at;
  acted = at;
  working = at;
  remember(at);
}

const AI_HOST_REFUSAL = (n: string, kind: 'list' | 'ancestor') =>
  `the window in front is ${kind === 'list' ? `${n}, an AI assistant` : `the app this agent runs in (${n})`} — nothing was sent. ` +
  'Focus your target window first: window {"action":"focus","title":"…"}. ' +
  "If this assistant's window IS your target, focus it with window focus and retry.";

/**
 * Is this error one of the guard's refusals (stopped, cancelled by the host, paused by the user, foreground changed, an AI assistant in front, held by confirm mode)? A tool that catches
 * errors from the input layer to try another way must let these through unchanged: the call was refused, it did not fail.
 */
export function isGuardRefusal(err: unknown): boolean {
  const m = err instanceof Error ? err.message : String(err);
  return m.startsWith('stopped by the user') || m.startsWith('cancelled: this call was stopped') || m.startsWith('paused by the user') || m.startsWith('the user is using the computer') || m.startsWith('foreground changed: ') || isFenceRefusal(err)
    || / is clawdcursor's own on-screen control — /.test(m)
    || m.startsWith('held: confirm mode') || m.startsWith('not confirmed: confirm mode')
    || /^the window in front is .+ — nothing was sent. Focus your target window first/.test(m);
}

/**
 * An AI assistant's own window (the chat the agent runs in) takes nothing the agent did not ask for: a model that typed before
 * focusing anything sent its text there (eval 2026-11-08). Focusing or opening the app is asking. A foreground the adapter
 * only guessed at (Linux without xdotool) is not evidence of anything, so it never blocks.
 */
async function refuseAiHost(now: Foreground, explicit: boolean): Promise<void> {
  if (explicit || now.guessed) return;
  const kind = await aiHostKind(now);
  if (kind) throw new Error(AI_HOST_REFUSAL(quoteScreenText(String(now.processName ?? '')), kind));
}

/** A launch that surfaced no window excuses a window of the app it started, by name, and nothing else. */
const openedBy = (now: Foreground): boolean => sameApp(openedName, now.processName);

/**
 * An act on an element by name (accessibility set_value / invoke / toggle / select) with no process given acts on the window
 * in front: when that is an AI assistant the agent did not focus or open, it is the chat. A target in another process is
 * the agent's own choice.
 */
async function byName(processId?: number): Promise<void> {
  stopCheck();
  await turn(false);
  const now = await readForeground().catch(() => null);
  // The fence: the process named, else the window in front, must be inside it. Checked before the background-process return below.
  let decided: number | undefined;
  if (processId !== undefined) { await fenceCheck('act by name', { pid: processId }); if (fenceActive()) decided = processId; }
  else decided = await fenceInput(now);
  // A target in another process is the agent's own choice. (An element of a Store app may be named by the app's process or by its frame's.)
  // The session log names that process's app, not the one in front (#365).
  if (!now || (processId !== undefined && processId !== now.processId && processId !== now.hostedProcessId)) {
    if (processId !== undefined) await byProcess(processId);
    return;
  }
  if (isOwnUiPid(now.processId)) return;   // the user clicked or dragged the pill: nothing of the agent's, so never the working window
  const explicit = (!!pending && matches(pending, now)) || openedBy(now) || (leaseExplicit && !!lease && sameTarget(lease, now));
  await refuseAiHost(now, explicit);
  const at: Foreground = { ...now, actPid: await verifiedPid(now, decided) };
  acted = at;
  working = at;
  // Named by process: the agent's own choice of window. With none given it is just the window in front, nobody's but the user's.
  if (processId !== undefined) remember(at);
}

/** App names by process id: a process keeps its name, so the window list is read once per process. */
// shortcut: a pid the OS reuses for another app keeps the old name; key by pid + start time if that ever shows up in a log.
const pidNames = new Map<number, { processName: string; appName?: string; handle?: number | string }>();

/**
 * An act that went to a process, not to the window in front — a by-name act on a background window, a page act over CDP
 * (#365): the session log names that process's app (as on the pill), never the app that happens to be in front. A Store
 * app is named as the app its frame hosts. It is where the agent works now, so the outline goes round it and the pill names
 * it (background mode: an agent that never touched the window in front still gets its frame, macOS run 2026-11-18). The
 * window input is bound to (the lease) stays where it is.
 */
async function byProcess(pid: number | null | undefined): Promise<void> {
  if (!pid || isOwnUiPid(pid)) return;
  let n = pidNames.get(pid);
  if (!n) {
    const w = (await readWindows().catch(() => [])).find(w => w.processId === pid || w.hostedProcessId === pid);
    if (w) {
      n = w.hostedProcessId === pid
        ? { processName: w.hostedProcessName || w.processName, appName: w.hostedAppName || w.appName, handle: w.handle }
        : { processName: w.processName, appName: w.appName, handle: w.handle };
      pidNames.set(pid, n);
    }
  }
  acted = { processId: pid, processName: n?.processName || `pid ${pid}`, appName: n?.appName, actPid: pid };
  working = { ...acted, handle: n?.handle };
  remember(working);
}

/**
 * The app the agent last acted in, by input or by name (the session log names it). Each act keeps its own foreground
 * read, so the same object back means the agent did not act on the window in front in between.
 */
export function actedIn(): { processName: string; appName?: string; processId: number; handle?: number | string; hostedProcessId?: number; actPid?: number } | undefined {
  return acted;
}

/** The app the agent's last input or act by name went to (the pill names it), or undefined before the first one. */
export function workingIn(): { processName: string; appName?: string } | undefined {
  return working;
}

/** The window the agent's last input or act by name went to (the outline goes around it), or undefined before the first one. */
export function workingWindow(): { processId: number; handle?: number | string } | undefined {
  return working && { processId: working.processId, handle: working.handle };
}

/** After the input: no read. A focus-moving one opens the window in which a new window in front is the agent's own doing. */
function done(movesFocus: boolean): void {
  if (movesFocus) movedAt = Date.now();
}

/**
 * The window the agent just focused or opened is where it works now: the outline and the pill go to it once it is in
 * front, with no act needed (macOS eval 2026-11-10: after open_app or window focus the outline stayed on the previous app,
 * hidden, through every read that followed). Only `working` moves: the lease, and what the next input is refused for,
 * are still decided by before().
 */
async function arrived(): Promise<void> {
  const q = pending;
  const mine = (f: Foreground) => (q ? matches(q, f) : openedBy(f));
  for (let tries = FOCUS_ARRIVAL_MS / 100; ; tries--) {
    const now = await readForeground().catch(() => null);
    if (!now) return;
    if (mine(now) && !isOwnUiPid(now.processId)) { working = now; remember(now); if (q) { pendingArrived = now; bindTarget(q, now); } return; }
    if (tries <= 0 || pending !== q) return;
    await new Promise(r => setTimeout(r, 100));
  }
}

/** The agent focused a window: the next input binds to it, not to whatever else is in front. */
async function focused(q: WindowQuery): Promise<void> {
  pending = q;
  pendingArrived = undefined;
  movedAt = Date.now();
  // The windows open now (Linux): the user's own, so one of them in front within the own-move window is their switch.
  await beforeMove();
  await arrived();
}

/**
 * The agent launched an app: its next input binds to the launched window, matched by pid OR title — the window often
 * belongs to another process than the one started (a UWP host, a browser's existing instance, an Electron launcher), and
 * the adapters report the title of the window that came up. When a launch reports neither, the next input binds to
 * whatever opens; an AI-assistant window is excused only if it is the app that was launched (`appName`).
 */
async function launched(r?: { pid?: number; title?: string; handle?: number | string }, appName?: string): Promise<void> {
  movedAt = Date.now();
  await beforeMove();
  pendingArrived = undefined;
  if (r?.pid || r?.title) pending = { processId: r.pid || undefined, title: r.title || undefined, ...(handleOf(r) ? { handle: handleOf(r) } : {}), opened: true };
  else {
    clearTarget();
    lease = undefined;
    working = undefined;
    pending = null;
    openedName = appName?.trim() || null;
  }
  await arrived();
}

/** A wait: the agent declares it does nothing, so a window that comes up during it is the user's, not the agent's (#294). */
function settle(): void {
  movedAt = 0;
}

setInputGuard({ stopCheck, turn, before, beforeMove, done, focused, launched, byName, byProcess, notOwnUi });

/**
 * What an act that just ran went to, for the session log: the app's name as on the pill, the VERIFIED process (`actPid`)
 * and the window handle. `since` is `actedIn()` from before the call: the same object back means this call did not act
 * on a window, and there is nothing to record. A direct call and each step of a batch are recorded through this.
 */
export function actRecord(since: unknown): { app?: string; appPid?: number; appHandle?: number } {
  const w = acted;
  if (!w || w === since) return {};
  const id = (v: unknown) => (typeof v === 'number' && Number.isInteger(v) && v > 0 ? v : undefined);
  const app = appLabel(w.processName, w.appName);
  const appPid = id(w.actPid);
  const appHandle = id(w.handle);
  return { ...(app ? { app } : {}), ...(appPid ? { appPid } : {}), ...(appHandle ? { appHandle } : {}) };
}
