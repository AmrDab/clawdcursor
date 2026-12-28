/**
 * Control banner — the on-screen "desktop control in progress" indicators:
 *   - the pill: topmost, never-focused; a small dotted orb (a pulsing dot on Linux), what the agent is doing
 *     ("running in background · Typing in Edge", sent as `ACTIVITY <text>` on its stdin), the time since
 *     it appeared, a Pause button (BANNER_PAUSE: the user holds the agent, control.ts; `HELD ON` makes it Resume) and a
 *     Stop button (a double-click anywhere stops too).
 *   - the outline: a thin, click-through amber border around the window the
 *     agent is working in (control.ts workingWindow), and nothing else: no fill,
 *     nothing on the rest of the screen, nothing at all while no window is known.
 *     Only that one window, while it is visible, in front or not (owner, 2026-11-19: outlines on the agent's earlier
 *     windows too were overwhelming). Never the pill or another overlay. Spawned/killed in lockstep with the pill;
 *     `TARGET <handle> <pid>` on its stdin names the window, a bare `TARGET` none.
 *   - the glow (Windows, macOS): a click-through amber glow along every screen edge, the FOREGROUND mode of the indicator: up only
 *     while the agent's input goes to the foreground (a guarded keyboard/mouse method, an R2 burst: foreground()) and for
 *     ~1.5 s after; `ON` / `OFF` on its stdin. Background acts (by name, window messages, page acts) get the outline alone.
 * What the user sees, by state (the mode comes from pointer-guard.ts GUARDED_METHODS: `foreground` or `background`):
 *
 *   state                 screen                                   pill
 *   background            amber outline round the agent's window   "running in background · <activity>"
 *   foreground            full-screen amber glow (+ the outline)   "requires foreground · <activity>"
 *   needs the user        full-screen blue glow + the pause card   the card (pause_for_user)
 *   the user's turn       no glow                                  "Paused — your turn" / "Paused"
 *
 * Background is the default. Foreground is on while real keyboard/mouse input is going to the window in front, or an R2
 * burst runs, and for FOREGROUND_TAIL_MS after the last of it (ControlBanner.foreground()). The mode text carries no
 * product name: a host's own pill (CLAWD_PILL_CMD) shows the same line.
 *
 * All exit by themselves when their stdin closes: a host that hard-kills this
 * process must not leave them on screen.
 *
 * One contract, three drawers (same modes, same stdout lines):
 *   - Windows: scripts/banner.ps1 + scripts/window-outline.ps1 + scripts/edge-glow.ps1 (WinForms)
 *   - macOS:   scripts/mac/overlay.swift (pill / outline / glow), compiled once into ~/.clawdcursor/bin
 *   - Linux:   scripts/linux/overlay.py (GTK 3; X11, or Wayland via XWayland)
 * Where the drawer can't run (no swiftc, no python3-gi, no display) the overlay
 * is unavailable: nothing is drawn and pauses fall back to failing fast.
 *
 * Transparency contract: whenever an agent is actively driving this desktop,
 * a human at the machine sees it — and can kill it (double-click → the parent
 * runs the `clawdcursor stop` flow). Two lifecycles feed it:
 *
 * Paused mode (pause-gate.ts): when an agent hands the desktop to the user at a
 * roadblock, both overlays are respawned in their paused form — a BLUE outline and
 * a pill that says what to do, with Resume / End task. The pill prints
 * BANNER_RESUME / BANNER_END; showRunning() swaps back to the amber form. The card can add choice buttons
 * (CLAWD_BANNER_CHOICES, a JSON array of strings; a click prints BANNER_CHOICE <index>) and a text box
 * (CLAWD_BANNER_INPUT, JSON {placeholder?, multiline?}; sent as BANNER_REPLY like "Something else").
 *
 *   - pin()/unpin(): a pinned banner ignores idle timers. Nothing pins it in
 *     production; a stop (surface/serve.ts) calls unpin() to hide it.
 *   - touch(): every consequential (safetyTier ≥ 1) MCP tool call pokes the
 *     banner; it shows on the first poke and auto-hides after IDLE_HIDE_MS of
 *     inactivity. This covers EXTERNAL agents (editor-hosted over stdio or
 *     HTTP /mcp) where there is no task boundary to hook.
 *
 * Disable via `--no-banner` or CLAWD_NO_BANNER=1.
 *
 * A host app can draw the pill itself (docs/pill-host.md): CLAWD_PILL_CMD names its command, which gets the same args,
 * environment and stdin/stdout lines as the built-in pill; CLAWD_OWN_UI_PIDS names the processes whose windows it is in.
 */

import { execFileSync, spawn, type ChildProcess } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import { psOpts, powershellExe } from '../platform/ps-spawn';
import * as readline from 'readline';
import { getPackageRoot } from '../paths';
import { macOverlayBinary } from '../platform/mac-swift-binary';
import { setBeforePointerPress, setBeforeCapture, setOwnUiPids, isOwnUiPid, setOnAgentInput, setOnAgentInputDone, setOnAgentPoint, setOnAgentWait, GUARDED_METHODS, isForegroundInput } from '../platform/pointer-guard';
import type { PauseAnswer, PauseInfo } from './pause-gate';
import { publishOverlayState, foreignOverlayState } from './overlay-state';
import { holdControl, isStopped, releaseHold, setOnHold, workingIn, workingWindow, type HoldEvent } from './control';
import { appLabel } from './app-label';
import { burstCount, resetBurstCount, setOnBurst, type BurstEvent } from '../platform/foreground-burst';
import { logger } from './observability/logger';

const IDLE_HIDE_MS = 30_000;
/**
 * When the agent goes quiet after acting, the pill says so for this long before it hides: its last message is in the
 * chat, which the user, watching the screen, may not be looking at.
 */
const STOPPED_NOTE_MS = 10_000;
const STOPPED_TEXT = 'agent stopped · its message is in your chat';
/** How long the pill stays hidden around an agent's click, and how long to wait for it to be gone before clicking. */
const DODGE_MS = 1_500;
const DODGE_SETTLE_MS = 90;
const PAUSED_OUTLINE = '#3b82f6'; // blue — "your turn"
/** What the pill says while it is the user's turn: an R2 burst paused for them, or a takeover waiting to see if they are done. */
const PAUSED_LABEL = 'Paused — your turn';
/** ...and while they hold it (the pill's Pause): Resume on the pill continues. */
const HELD_LABEL = 'Paused';

/** What the running pill says first, by mode: it comes before the activity, so a cut-off pill loses the activity, not the mode. */
const MODE_TEXT = { background: 'running in background', foreground: 'requires foreground' } as const;
type IndicatorMode = keyof typeof MODE_TEXT;

/** How long the full-screen glow stays up after the last foreground input, or after a foreground burst ends. */
const FOREGROUND_TAIL_MS = 5_000;
/** A pill that lived this long was working: its death does not count against the respawn cap. */
const PILL_LIVED_MS = 10_000;
/** A host's pill that is gone this soon without a line on stdout never started: the built-in pill takes over. */
const HOST_PILL_START_MS = 2_000;

/**
 * Which form of the overlay to draw: running (default) or paused for the user. `activity` is what the running pill says
 * ("Typing in Edge"); `app` names the agent's window on the paused card.
 */
export interface OverlayMode { paused?: PauseInfo; activity?: string; app?: string }

/**
 * "Typing in Edge" — what the running pill shows for a guarded method (pointer-guard.ts GUARDED_METHODS); undefined for
 * one it has no words for. Only window-checked input names the app: it read the window in front first. The others
 * (accessibility, the browser driver) only say what they do.
 */
export function activityLabel(method: string, processName?: string, appName?: string): string | undefined {
  const g = GUARDED_METHODS[method];
  if (!g?.activity) return undefined;
  const app = g.kind === 'foreground' ? appLabel(processName, appName) : undefined;
  return app ? `${g.activity} in ${app}` : g.activity;
}
type Spawner = (mode: OverlayMode) => ChildProcess;
/** The window the outline goes around: Windows and Linux find it by handle, macOS by its process. */
type WorkingWindow = { processId: number; handle?: number | string };

/** One line to an overlay's stdin; false when it has none or is gone. */
function send(child: ChildProcess | null, line: string): boolean {
  const stdin = child?.stdin;
  if (!stdin || stdin.destroyed || !stdin.writable) return false;
  try { stdin.write(`${line}\n`); return true; } catch { return false; }
}

/**
 * CLAWD_INDICATOR_TRACE=<file>: one JSON line per glow event (spawn, each command sent, exit), appended with a millisecond
 * time. The benchmark reads it to count how often the glow flashes (bench/lib/indicator.ts). Unset: nothing happens.
 */
function traceGlow(child: ChildProcess, paused: boolean): void {
  const file = process.env.CLAWD_INDICATOR_TRACE;
  if (!file) return;
  const log = (e: Record<string, unknown>) => { try { fs.appendFileSync(file, `${JSON.stringify({ t: Date.now(), ...e })}\n`); } catch { /* a trace never breaks control */ } };
  log({ ev: 'spawn', paused });
  const stdin = child.stdin;
  if (stdin) {
    const write = stdin.write.bind(stdin) as (...a: unknown[]) => boolean;
    (stdin as { write: unknown }).write = (chunk: unknown, ...rest: unknown[]) => {
      for (const l of String(chunk).split('\n')) if (l) log({ ev: 'cmd', cmd: l });
      return write(chunk, ...rest);
    };
  }
  child.on('exit', () => log({ ev: 'exit' }));
}

const ANSWER_LINES: Record<string, PauseAnswer> = { BANNER_RESUME: 'resume', BANNER_END: 'end' };

/**
 * "Something else" on the paused pill: `BANNER_REPLY <base64 of the UTF-8 text>` — base64 so a typed newline or
 * a line that happens to read "BANNER_END" can't be mistaken for another answer.
 */
export function parseReplyLine(line: string): string | null {
  const m = /^BANNER_REPLY ([A-Za-z0-9+/=]*)$/.exec(line);
  if (!m) return null;
  const text = Buffer.from(m[1], 'base64').toString('utf8').trim();
  return text || null;
}

/**
 * A choice button on the paused card: `BANNER_CHOICE <index>` (0-based, into the pause's `choices`). Only the index
 * crosses the pipe; the gate looks the text up itself, so the pill can never put words in the user's mouth.
 */
export function parseChoiceLine(line: string): number | null {
  const m = /^BANNER_CHOICE (\d{1,2})$/.exec(line);
  return m ? Number(m[1]) : null;
}

export const psArgs = (script: string, extra: string[] = []) =>
  ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-File', script, ...extra];

const OVERLAY_OS = new Set(['win32', 'darwin', 'linux']);
/** The pills that speak realtime's lines (MIC, LEVEL, LINES, MENU in; CHOOSE, LISTEN out). */
const REALTIME_PILL_OS = new Set(['win32', 'darwin']);
const macScript = () => path.join(getPackageRoot(), 'scripts', 'mac', 'overlay.swift');
const linuxScript = () => path.join(getPackageRoot(), 'scripts', 'linux', 'overlay.py');

/**
 * The name on the pill and on the pause card: "Realtime" when this server was started by a `clawdcursor realtime` run (the
 * rule of realtime-link.ts realtimeToken: its run id and its token of 32+ characters), "ClawdCursor" for every other host.
 */
export const pillBrand = (env: NodeJS.ProcessEnv = process.env): string =>
  (env.CLAWDCURSOR_RUN_ID && (env.CLAWDCURSOR_RT_TOKEN ?? '').length >= 32 ? 'Realtime' : 'ClawdCursor');

// The paused text goes through the environment, not argv — no quoting of
// arbitrary model-written text into a command line.
export const overlayEnv = (mode: OverlayMode, extra: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv => ({
  ...process.env,
  ...extra,
  // Always set, so a stray variable in our own environment never shows.
  CLAWD_BANNER_ACTIVITY: mode.activity ?? '',
  CLAWD_BANNER_APP: mode.app ?? '',
  CLAWD_BANNER_BRAND: pillBrand(),
  // The message is model-written: say so on screen, so injected text can't pose
  // as clawdcursor's own instructions. The drawer plays a short system sound when
  // the paused pill appears, so a user who isn't looking hears it's their turn
  // (#237); CLAWD_PAUSE_SOUND=0 turns it off.
  ...(mode.paused ? {
    CLAWD_BANNER_MODE: 'paused',
    CLAWD_BANNER_MESSAGE: `The agent says: ${mode.paused.message}`,
    CLAWD_PAUSE_SOUND: process.env.CLAWD_PAUSE_SOUND === '0' ? '0' : '1',
    // The card: JSON, so any text survives (always set, so a stray variable in our own environment never shows).
    CLAWD_BANNER_CHOICES: mode.paused.choices ? JSON.stringify(mode.paused.choices) : '',
    CLAWD_BANNER_INPUT: mode.paused.input ? JSON.stringify(mode.paused.input) : '',
  } : {}),
});

/** The mode in argv as well as the env, so a process listing shows a paused
 *  pill apart from the running one (#237). The drawers read the env. */
export const pillArgs = (mode: OverlayMode): string[] => (mode.paused ? ['--paused'] : []);

/**
 * CLAWD_PILL_CMD: the command of a host app that draws the pill itself, as a JSON array argv
 * (`["C:\\node.exe","C:\\app\\pill-host.mjs"]`). Null when it is not a non-empty array of strings.
 */
export function parsePillCmd(raw: string | undefined): string[] | null {
  try {
    const v: unknown = JSON.parse(raw ?? '');
    return Array.isArray(v) && v.length > 0 && v.every(a => typeof a === 'string') && v[0].trim() ? v as string[] : null;
  } catch {
    return null;
  }
}

const pidList = (raw: string | undefined): number[] =>
  (raw ?? '').split(',').map(p => p.trim()).filter(p => /^[1-9]\d{0,9}$/.test(p)).map(Number);
/** The pids file as last read: read again at most once a second, and kept when a read fails (the host is rewriting it). */
let pidsFile: { file: string; at: number; pids: number[] } | null = null;

/**
 * CLAWD_OWN_UI_PIDS: comma-separated pids of a host app's processes whose windows are clawdcursor's own UI (a hosted
 * pill is a window of the host, not of the command clawdcursor spawned). Entries that are not a pid are ignored.
 * CLAWD_OWN_UI_PIDS_FILE: a file with more of them in the same form, which the host may rewrite while clawdcursor
 * runs (a web view's processes come and go; the environment is read once, at the start).
 */
export function hostUiPids(raw: string | undefined = process.env.CLAWD_OWN_UI_PIDS, file: string | undefined = process.env.CLAWD_OWN_UI_PIDS_FILE): number[] {
  const named = pidList(raw);
  if (!file) return named;
  if (pidsFile?.file !== file || Date.now() - pidsFile.at >= 1000) {
    let pids = pidsFile?.file === file ? pidsFile.pids : [];
    try { pids = pidList(fs.readFileSync(file, 'utf8')); } catch { /* keep what was read last */ }
    pidsFile = { file, at: Date.now(), pids };
  }
  return [...named, ...pidsFile.pids];
}

/** What the overlay shows right now (the control banner state). */
export type OverlayState =
  | { mode: 'hidden' }
  | { mode: 'running' }
  | { mode: 'paused'; message: string; since: number };

let linuxReady: boolean | null = null;

/**
 * Can this machine draw the overlay right now? Windows always; macOS once the
 * Swift drawer is compiled (the compile starts here, in the background);
 * Linux when python3 + GTK can open the X display (probed once).
 */
function overlayReady(): boolean {
  if (process.platform === 'win32') return true;
  if (process.platform === 'darwin') {
    if (macOverlayBinary.cached(macScript())) return true;
    void macOverlayBinary.compile(macScript());
    return false;
  }
  if (process.platform === 'linux') {
    if (linuxReady === null) {
      try {
        linuxReady = !!process.env.DISPLAY && execFileSync('python3', [linuxScript(), '--probe'], {
          encoding: 'utf8', timeout: 5000, stdio: ['ignore', 'pipe', 'ignore'],
          env: { ...process.env, GDK_BACKEND: 'x11' },
        }).trim() === 'ok';
      } catch {
        linuxReady = false;
      }
    }
    return linuxReady;
  }
  return false;
}

/** The outline drawer's flags: the paused form is blue and still (#392). */
export function outlineFlags(paused: boolean, platform: NodeJS.Platform): string[] {
  if (!paused) return [];
  return platform === 'win32' ? ['-Color', PAUSED_OUTLINE, '-Paused'] : ['--color', PAUSED_OUTLINE, '--paused'];
}

/** The glow drawer's flags on Windows: the pill's pid, so the glow stays under it (and under the paused card). */
export function glowFlags(pillPid?: number): string[] {
  return pillPid ? ['-PillPid', String(pillPid)] : [];
}

/** The glow's colour: blue at a pause, the user's turn (owner, 2026-11-18; v1.5's paused glow); else the drawer's amber. */
/**
 * The window number a TARGET line gives the outline drawer for a window. macOS knows no window number for a window it
 * lists: its handle is the process id (mac-ax.ts toWindow), which no window has, so the drawer found nothing and drew
 * no outline at all (Mac run, 2026-11-18). There it is 0, the drawer's "the process's front window". A Windows handle is
 * the window's own.
 */
export function outlineWindowNumber(handle: number | string | undefined, pid: number, platform: NodeJS.Platform = process.platform): number {
  const n = Number(handle) || 0;
  return platform !== 'win32' && n === pid ? 0 : n;
}

export function glowColorFlags(paused: boolean, platform: NodeJS.Platform): string[] {
  if (!paused) return [];
  return platform === 'win32' ? ['-Color', PAUSED_OUTLINE] : ['--color', PAUSED_OUTLINE];
}

class ControlBanner {
  private child: ChildProcess | null = null;        // the pill (carries BANNER_STOP)
  private glowChild: ChildProcess | null = null;    // the full-screen edge glow: up only while the agent's input goes to the foreground
  private outlineChild: ChildProcess | null = null; // the border around the agent's window
  private idleTimer: ReturnType<typeof setTimeout> | null = null;
  /** Counts the "agent stopped" note on the pill, which comes before the hide. */
  private stoppedTimer: ReturnType<typeof setTimeout> | null = null;
  /** The agent did a tier-1+ act since the last idle hide: only then is "stopped" worth saying. */
  private acted = false;
  private pinned = false;
  private enabled = OVERLAY_OS.has(process.platform) && process.env.CLAWD_NO_BANNER !== '1';
  private ready: () => boolean = overlayReady;
  private onStopRequested: (() => void) | undefined;
  private paused: PauseInfo | null = null;
  private onAnswer: ((a: PauseAnswer, reply?: string, choice?: number) => void) | undefined;
  private onRefocus: ((pid?: number) => void) | undefined;
  private hostPillOff = false;

  /** The host's pill command (CLAWD_PILL_CMD), or null: not set, not valid, or it failed once in this process. */
  private hostPill(): string[] | null {
    const raw = process.env.CLAWD_PILL_CMD;
    if (!raw || this.hostPillOff) return null;
    const argv = parsePillCmd(raw);
    if (!argv) this.dropHostPill('not a JSON array of strings');
    return argv;
  }

  /** The host's pill cannot be used: say so once, and draw the built-in pill from here on. */
  private dropHostPill(reason: string): void {
    if (this.hostPillOff) return;
    this.hostPillOff = true;
    logger.warn('banner.host_pill_failed', { reason, fallback: 'built-in pill' });
  }

  private spawner: Spawner = (mode) => {
    // stdin carries `HIDE <ms>` (dodge) to the pill; stdout carries its answers.
    const stdio: ['pipe', 'pipe', 'ignore'] = ['pipe', 'pipe', 'ignore'];
    const host = this.hostPill();
    if (host) return spawn(host[0], [...host.slice(1), ...pillArgs(mode)], { stdio, windowsHide: true, env: overlayEnv(mode) });
    if (process.platform === 'darwin') {
      return spawn(macOverlayBinary.cached(macScript())!, ['pill', ...pillArgs(mode)], { stdio, env: overlayEnv(mode) });
    }
    if (process.platform === 'linux') {
      return spawn('python3', [linuxScript(), 'pill', ...pillArgs(mode)], { stdio, env: overlayEnv(mode, { GDK_BACKEND: 'x11' }) });
    }
    const script = path.join(getPackageRoot(), 'scripts', 'banner.ps1');
    return spawn(powershellExe(), psArgs(script, pillArgs(mode)),
      // windowsHide: suppress the console/csc.exe compile flash so the pill spawn
      // can't briefly steal foreground from the app the agent is driving.
      psOpts({ stdio, windowsHide: true, env: overlayEnv(mode) }));
  };
  private outlineSpawner: Spawner = (mode) => {
    const stdio: ['pipe', 'pipe', 'ignore'] = ['pipe', 'pipe', 'ignore']; // stdin names the window; stdout: OUTLINE_CAPTURABLE
    const flags = outlineFlags(!!mode.paused, process.platform);
    if (process.platform === 'darwin') {
      return spawn(macOverlayBinary.cached(macScript())!, ['outline', ...flags], { stdio });
    }
    if (process.platform === 'linux') {
      return spawn('python3', [linuxScript(), 'outline', ...flags], { stdio, env: { ...process.env, GDK_BACKEND: 'x11' } });
    }
    const script = path.join(getPackageRoot(), 'scripts', 'window-outline.ps1');
    return spawn(powershellExe(), psArgs(script, flags),
      psOpts({ stdio, windowsHide: true }));
  };

  private glowSpawner: Spawner = (mode) => {
    const stdio: ['pipe', 'pipe', 'ignore'] = ['pipe', 'pipe', 'ignore']; // stdin: ON / OFF / HIDE, and its EOF ends the glow
    const color = glowColorFlags(!!mode.paused, process.platform);
    if (process.platform === 'darwin') return spawn(macOverlayBinary.cached(macScript())!, ['glow', ...color], { stdio });
    if (process.platform !== 'win32') throw new Error('the full-screen glow is Windows and macOS only');
    const script = path.join(getPackageRoot(), 'scripts', 'edge-glow.ps1');
    return spawn(powershellExe(), psArgs(script, [...glowFlags(this.child?.pid), ...color]),
      psOpts({ stdio, windowsHide: true }));
  };

  /**
   * Hide the pill for a moment so an agent's click under it reaches the app instead (it comes back by itself after `ms`).
   * The pill is a real window at the top centre — where browsers keep their tab strip and address bar. Called before every
   * synthetic mouse press, drag or scroll (pointer-guard.ts). The outline is click-through and stays — except
   * `forCapture`, where the OS cannot keep a window out of a capture: then it steps aside too.
   */
  async dodge(ms = DODGE_MS, forCapture = false): Promise<void> {
    const pill = send(this.child, `HIDE ${ms}`);
    const outline = forCapture && send(this.outlineChild, `HIDE ${ms}`);
    const glow = forCapture && send(this.glowChild, `HIDE ${ms}`);
    if (pill || outline || glow) await new Promise(r => setTimeout(r, DODGE_SETTLE_MS));
  }

  // The Windows and macOS overlays keep themselves out of captures (WDA_EXCLUDEFROMCAPTURE, sharingType none + the
  // helper's filter). Linux cannot, and Windows 10 before 2004 cannot either: there the outline says OUTLINE_CAPTURABLE.
  private capturable = process.platform === 'linux';

  /** Before a screenshot or OCR: where the overlay would be in the capture, the pill and the outline step aside. */
  async beforeCapture(): Promise<void> {
    if (this.capturable) await this.dodge(DODGE_MS, true);
  }

  private working: WorkingWindow | undefined;
  private target = ''; // the last line the live outline was sent

  /** The window the agent works in now: the outline moves to it, or draws nothing when there is none. */
  setWorkingWindow(w: WorkingWindow | undefined): void {
    if (w && isOwnUiPid(w.processId)) return;   // the pill and the other overlays are never framed
    this.working = w;
    // The window the agent works in now and no other (owner, 2026-11-19: its earlier windows outlined too were overwhelming).
    const line = w ? `TARGET ${outlineWindowNumber(w.handle, w.processId)} ${w.processId}` : 'TARGET';
    if (line === this.target) return;
    if (send(this.outlineChild, line)) this.target = line;
  }

  private bursts = 0; // R2 foreground bursts in flight
  private glowTail: ReturnType<typeof setTimeout> | null = null;

  /**
   * Foreground mode: the agent's input goes to the foreground (a SendInput-backed method, or inside an R2 burst), so the
   * full-screen glow is up, for the whole burst and a short tail after the last input or the burst's end. Everything else
   * is background mode: the window frame alone. `burst`: true when a burst starts, false when it ends, none for one input.
   */
  foreground(burst?: boolean): void {
    if (burst !== undefined) this.bursts = Math.max(0, this.bursts + (burst ? 1 : -1));
    if (this.paused) return;   // the blue paused glow is up, and stays up until Resume / End task
    if (this.turnLabel) return; // the user's turn: no glow while they work
    if (this.glowTail) clearTimeout(this.glowTail);
    this.glowTail = null;
    send(this.glowChild, 'ON');
    this.setMode('foreground');
    if (this.bursts > 0) return;
    this.armTail();
  }

  private armTail(): void {
    if (this.glowTail) clearTimeout(this.glowTail);
    this.glowTail = setTimeout(() => { this.glowTail = null; send(this.glowChild, 'OFF'); this.setMode('background'); }, FOREGROUND_TAIL_MS);
    this.glowTail.unref?.();
  }

  /** A foreground input finished: the tail counts from here, so a long input keeps the glow. No-op unless a tail is running. */
  foregroundDone(): void {
    if (this.glowTail) this.armTail();
  }

  private burstPaused = false;
  /** The user's turn from control.ts: a takeover waiting to see if they are done, or a hold until their Resume. */
  private userHold: 'takeover' | 'held' | null = null;
  /** What the pill says for the user's turn, or null while it is the agent's. */
  private turnLabel: string | null = null;

  /**
   * The user's turn as the pill shows it (owner, 2026-11-18): "Paused — your turn" while a burst is paused for them or a
   * takeover waits, "Paused" with a Resume button while they hold it. The glow goes OFF at once, no tail: a pulsing screen
   * while they work is the interruption they complained about. The blue glow stays for pause_for_user alone.
   */
  private refreshTurn(): void {
    const label = this.userHold === 'held' ? HELD_LABEL : (this.burstPaused || this.userHold) ? PAUSED_LABEL : null;
    if (label === this.turnLabel) return;
    if (label && !this.turnLabel) {
      this.mode = 'background'; // no glow in the user's turn; the label replaces the line, and the line is rebuilt after
      if (this.glowTail) clearTimeout(this.glowTail);
      this.glowTail = null;
      if (!this.paused) send(this.glowChild, 'OFF');
    }
    const orbChanged = !label !== !this.turnLabel;
    this.turnLabel = label;
    this.activity = label ?? '';
    if (label) { if (!this.paused) send(this.child, `ACTIVITY ${label}`); } else if (!this.paused) this.showActivity();
    // The orb (owner, 2026-11-18): it stops, in grey, for the user's turn, and works again after. The pause card's waits for
    // the user in blue by itself.
    if (orbChanged && !this.paused) send(this.child, `ORB ${label ? 'paused' : 'working'}`);
  }

  /**
   * An R2 burst's life as the indicator shows it. pause (the user interfered): the user's turn; resume: the glow and the
   * pill's label come back; end after a pause: the glow is already down.
   */
  burstEvent(e: BurstEvent): void {
    if (e === 'start' || (e === 'end' && !this.burstPaused)) return this.foreground(e === 'start');
    this.burstPaused = e === 'pause';
    this.refreshTurn();
    if (e === 'resume') this.foreground(); // glow back on (bursts > 0, so no tail)
    else if (e === 'end') this.bursts = Math.max(0, this.bursts - 1);
  }

  /** The user's turn from control.ts (takeover, hold, resumed): the pill's label, and Pause or Resume on it. */
  holdEvent(e: HoldEvent): void {
    const wasHeld = this.userHold === 'held';
    this.userHold = e === 'resumed' ? null : e;
    this.refreshTurn();
    const isHeldNow = this.userHold === 'held';
    if (wasHeld !== isHeldNow) this.onHeld?.(isHeldNow);
    if (wasHeld !== isHeldNow && !this.paused) send(this.child, isHeldNow ? 'HELD ON' : 'HELD OFF');
    // Held, the pill stays up (its Resume is the way back, touch); back to the agent, the idle hide counts again.
    if (wasHeld && !isHeldNow && this.child && !this.pinned && !this.paused) this.touch();
  }

  /** The ghost cursor: the outline draws a small pointer here (screen pixels, Windows; points, top-left origin, macOS) for about a second and a half. */
  ghost(x: number, y: number): void {
    if (process.platform === 'win32' || process.platform === 'darwin') send(this.outlineChild, `GHOST ${x} ${y}`);
  }

  private mode: IndicatorMode = 'background';
  private waiting: string | null = null; // the pill's line while the agent waits ("waiting for Notepad to load")
  private baseFg = false;                // `base` came from a foreground act: dropped once the agent is back in the background
  private base = '';     // what the agent is doing ("Typing in Edge"), without the mode
  private activity = ''; // the line the running pill was last sent (the user's turn: its label)

  /** The running pill's line: the mode, then what the agent is doing, then the takeover count. */
  private line(): string {
    // The agent is waiting (a wait it chose, or an app it started that is still coming up): the pill says that, not a mode.
    if (this.waiting) return this.waiting;
    const n = burstCount(); // R2 foreground bursts this session (D1: allowed when the user is idle, counted and shown)
    const line = this.base ? `${MODE_TEXT[this.mode]} · ${this.base}` : MODE_TEXT[this.mode];
    return n ? `${line} · ${n} quick takeover${n > 1 ? 's' : ''}` : line;
  }

  /** Send the running pill's line when it changed; not while it is the user's turn (the pill says that), shown again after. */
  private showActivity(): void {
    if (this.turnLabel) return;
    const line = this.line();
    if (line === this.activity) return;
    this.activity = line;
    if (!this.paused) send(this.child, `ACTIVITY ${line}`);
  }

  private setMode(mode: IndicatorMode): void {
    if (mode === this.mode) return;
    this.mode = mode;
    // "running in background · Pressing keys" says two things at once (owner, 2026-11-19): what a foreground act did is
    // not shown once the agent is back in the background.
    if (mode === 'background' && this.baseFg) { this.base = ''; this.baseFg = false; }
    this.showActivity();
  }

  /** The agent waits (a wait call, an app it started still loading): "waiting", or the text given; null ends it. */
  setWaiting(text: string | null): void {
    const w = text ? cutWords(text.replace(/[\r\n]+/g, ' ').trim(), 60) || null : null;
    if (w === this.waiting) return;
    this.waiting = w;
    this.showActivity();
  }

  private activityListeners = new Set<(label: string) => void>();
  /** Told each new activity label ("Typing in Edge"): realtime shows it as its step line (realtime-link.ts). Returns the unsubscribe. */
  onActivity(fn: (label: string) => void): () => void {
    this.activityListeners.add(fn);
    return () => { this.activityListeners.delete(fn); };
  }

  /** What the agent is doing now ("Typing in Edge"): the running pill shows it after the mode; a new pill starts with it. */
  setActivity(label: string, foreground = false): void {
    const base = cutWords(label.replace(/[\r\n]+/g, ' ').trim(), 60);
    if (!base) return;
    for (const fn of this.activityListeners) { try { fn(base); } catch { /* cosmetic */ } }
    this.base = base;
    this.baseFg = foreground;
    this.showActivity();
  }

  // ── Realtime (the person's own `clawdcursor realtime` run, over realtime-link.ts): the pill is its interface. Windows and macOS:
  // their pills (banner.ps1, overlay.swift) read MIC / LEVEL / LINES / MENU; Linux's overlay.py does not yet, so there the pill stays the plain one. ──
  private rtMic = '';     // idle | listening | transcribing | working | dormant
  private rtLines = '';   // the thread under the pill, as one JSON line

  /** The mic state the pill shows: a mic icon and its words, or blank when idle. The pill is kept up while realtime runs. */
  realtimeMic(state: string): void {
    if (!REALTIME_PILL_OS.has(process.platform) || !/^(idle|listening|transcribing|working|dormant)$/.test(state)) return;
    const first = this.rtMic === '';
    this.rtMic = state;
    // The pill is pinned for the whole run, so nothing else ends a request: when realtime is not working any more, the window
    // that was framed for it is let go (the next act frames its window again).
    if (state !== 'working' && state !== 'transcribing') this.setWorkingWindow(undefined);
    if (first) this.pin();
    else if (!this.child) this.revivePill('mic');   // a pill that is gone while realtime runs: draw it again (the 3-in-60-s cap holds across mic changes)
    if (!this.paused) send(this.child, `MIC ${state}`);
  }

  // The pill is realtime's interface: if its process exits while realtime runs (and we did not end it), it is drawn again.
  // Every self-made end (killChildren, forceHide, unpin, setEnabled(false)) clears this.child first, so the 'exit' handler
  // sees a child that is no longer current and never gets here. At most 3 in 60 s: a pill that cannot stay up is not respawned in a loop.
  private respawnTimes: number[] = [];
  private respawnGaveUp = false;
  private revivePill(reason: string): void {
    if (!this.rtMic || !this.pinned || !this.enabled || this.paused || this.child) return;
    const now = Date.now();
    this.respawnTimes = this.respawnTimes.filter(t => now - t < 60_000);
    if (this.respawnTimes.length >= 3) {
      if (!this.respawnGaveUp) logger.warn('banner.respawn_giveup', { reason });
      this.respawnGaveUp = true;   // only for the log: a mic change after the 60 s window may try again
      return;
    }
    this.respawnTimes.push(now);
    logger.info('banner.respawn', { reason });
    this.show();   // spawnPill sends MIC, LINES and MENU again
  }
  /** The microphone level, 0..1, about ten times a second while listening. */
  realtimeLevel(v: number): void {
    if (!REALTIME_PILL_OS.has(process.platform) || !this.rtMic || this.paused) return;
    send(this.child, `LEVEL ${Math.max(0, Math.min(1, Number(v) || 0)).toFixed(2)}`);
  }
  /** The thread under the pill: [{t: text, d: dimmed}], at most 3. An empty list clears it. */
  realtimeLines(lines: { t: string; d?: boolean }[]): void {
    if (!REALTIME_PILL_OS.has(process.platform) || !this.rtMic) return;
    this.rtLines = JSON.stringify(lines.slice(-3).map(l => ({ t: cutWords(String(l.t).replace(/[\r\n]+/g, ' '), MAX_LINE), d: !!l.d })));
    if (!this.paused) send(this.child, `LINES ${this.rtLines}`);
  }

  /**
   * What the person has said so far in answer to the card on screen (realtime): shown in the card's text box, where they can
   * read it, change it or send it themselves. Only a card with a text box, and only the pills that speak realtime's lines.
   * Base64 of the UTF-8 text, as the card's own BANNER_REPLY: one line whatever was said.
   */
  cardDraft(text: string): boolean {
    if (!REALTIME_PILL_OS.has(process.platform) || !this.paused?.input) return false;
    return send(this.child, `DRAFT ${Buffer.from(cut(String(text).replace(/[\r\n]+/g, ' ').trim(), MAX_DRAFT), 'utf8').toString('base64')}`);
  }

  /** A line of realtime's own on the card on screen, in place of its title ("Was that a yes?"); an empty one puts the title back. Base64, as DRAFT. */
  cardNote(text: string): boolean {
    if (!REALTIME_PILL_OS.has(process.platform) || !this.paused) return false;
    return send(this.child, `NOTE ${Buffer.from(cut(String(text).replace(/[\r\n]+/g, ' ').trim(), MAX_NOTE), 'utf8').toString('base64')}`);
  }

  private rtMenu = '';                 // the right-click menu, as one JSON line
  private rtMenuIds = new Set<string>();  // the ids the pill may answer with: those of the last menu sent
  private onChoose: ((id: string) => void) | undefined;
  /** Told the id of the menu row the person chose on the pill (realtime-link.ts sends it to realtime). Returns the unsubscribe. */
  onMenuChoice(fn: (id: string) => void): () => void { this.onChoose = fn; return () => { if (this.onChoose === fn) this.onChoose = undefined; }; }
  /** The pill's right-click menu, from realtime. Anything that is not a well-formed menu is dropped. */
  realtimeMenu(menu: unknown): boolean {
    if (!REALTIME_PILL_OS.has(process.platform) || !this.rtMic) return false;
    const m = sanitizeMenu(menu);
    if (!m) return false;
    this.rtMenu = JSON.stringify(m.menu); this.rtMenuIds = m.ids;
    if (!this.paused) send(this.child, `MENU ${this.rtMenu}`);
    return true;
  }
  /** A row chosen on the pill: only an id of the menu last sent counts. */
  private menuChoice(id: string): void {
    if (!MENU_ID.test(id) || !this.rtMenuIds.has(id)) return;
    if (id === 'stop') this.onStopRequested?.();       // the same as the pill's own Stop, Pause and Resume buttons
    else if (id === 'pause') holdControl('pill');
    else if (id === 'resume') releaseHold('pill');
    else this.onChoose?.(id);
  }
  private onListen: (() => void) | undefined;
  /** Told when the person clicks the pill's play button (only drawn in realtime mode): realtime then listens, as for a tap of the hotkey. */
  onListenClick(fn: () => void): void { this.onListen = fn; }
  private onHeld: ((on: boolean) => void) | undefined;
  /** Told when the user's hold (the pill's Pause) goes on or off, so realtime's menu offers the other one (realtime-link.ts). */
  onHeldChange(fn: (on: boolean) => void): void { this.onHeld = fn; }

  /** Wire the double-click → stop callback (the `clawdcursor stop` flow). */
  configure(opts: { onStopRequested?: () => void }): void {
    this.onStopRequested = opts.onStopRequested;
    if (this.enabled) this.ready(); // start the macOS compile / Linux probe before the first tool call
  }

  /** Hard enable/disable (CLI --no-banner / config). Disabling hides immediately. */
  setEnabled(v: boolean): void {
    this.enabled = v && OVERLAY_OS.has(process.platform) && process.env.CLAWD_NO_BANNER !== '1';
    if (!this.enabled) this.forceHide();
  }

  isVisible(): boolean {
    return this.child !== null;
  }

  /**
   * Pids of the live overlay processes (pill, outline, glow) — the user's controls, never a target (own-ui-guard.ts) — and
   * of the host app that draws the pill, when it named itself (CLAWD_OWN_UI_PIDS).
   */
  overlayPids(): number[] {
    return [this.child?.pid, this.outlineChild?.pid, this.glowChild?.pid, ...hostUiPids()].filter((p): p is number => typeof p === 'number');
  }

  /** The overlay's current mode; a pending pause is 'paused' with its message. */
  state(): OverlayState {
    if (this.paused) return { mode: 'paused', message: this.paused.message, since: this.paused.since };
    return this.child ? { mode: 'running' } : { mode: 'hidden' };
  }

  /** True when the overlay can be drawn here — the pause gate's precondition. */
  canShow(): boolean {
    // A host's pill needs none of the built-in drawer (the macOS compile, GTK on Linux); the outline still does.
    return this.enabled && (this.hostPill() !== null || this.ready());
  }

  /**
   * canShow(), waiting on macOS for the drawer's first compile (after an install or an upgrade): until it is built
   * canShow() is false, and a pause asked for meanwhile said "no on-screen prompt" (Mac run, 2026-11-15).
   */
  async whenCanShow(): Promise<boolean> {
    if (this.enabled && process.platform === 'darwin' && !this.canShow()) await macOverlayBinary.compile(macScript());
    return this.canShow();
  }

  /**
   * Switch to the paused form (blue outline + instruction + Resume / End task) and
   * keep it up until showRunning(), regardless of pin or idle timers.
   */
  showPaused(info: PauseInfo, onAnswer: (a: PauseAnswer, reply?: string, choice?: number) => void, onRefocus?: (pid?: number) => void): void {
    if (!this.enabled) return;
    this.paused = info;
    this.activity = ''; // after the answer the pill says only the mode until the agent's next input, not what it did before
    this.base = '';
    this.onAnswer = onAnswer;
    this.onRefocus = onRefocus;
    // After an idle hide the outline has forgotten the window, but the card still names the app the agent worked in
    // (control.ts): where the paused form is an outline (Linux, no glow drawer), the blue one goes round that same window.
    if (!this.working) this.working = workingWindow();
    this.clearIdleTimer();
    this.killChildren();
    this.show();
  }

  /** Leave the paused form: back to the amber running overlay (or hidden). */
  showRunning(): void {
    if (!this.paused) return;
    this.paused = null;
    this.onAnswer = undefined;
    this.onRefocus = undefined;
    this.killChildren();
    if (this.pinned) this.show();
    else this.touch(); // external-agent session: running form, then the idle hide
  }

  /** Show and keep shown until unpin(). */
  pin(): void {
    if (!this.enabled || isStopped()) return;
    this.pinned = true;
    this.clearIdleTimer();
    this.show();
  }

  /** Release the task pin; hides unless tool activity re-touches it. */
  unpin(): void {
    this.pinned = false;
    if (!this.paused) this.forceHide(); // a pending pause keeps its prompt up
  }

  /**
   * Activity poke from a consequential tool call: show now, auto-hide after
   * IDLE_HIDE_MS without further pokes. No-op on the timer while pinned.
   */
  touch(idleMs: number = IDLE_HIDE_MS, act = false): void {
    if (!this.enabled || isStopped()) return; // after a stop, a refused call must not bring the pill back
    if (act) this.acted = true;   // a tier-1+ act of the agent's (mcp-server.ts, compact.ts): it may say "stopped" when it goes quiet
    this.endStoppedNote();
    this.show();
    if (this.pinned || this.paused || this.userHold === 'held') return; // a pin / pending pause / the user's hold owns visibility
    this.clearIdleTimer();
    this.idleTimer = setTimeout(() => {
      this.idleTimer = null;
      // A call still in flight (a batch inside a 30 s wait) has control: hiding now told the user it was done (#294).
      if (this.holds > 0) { this.idleWhileHeld = true; return; }
      // Held: the pill's Resume is the user's way back, so it stays.
      if (!this.pinned && !this.paused && this.userHold !== 'held') this.idleHide();
    }, idleMs);
    this.idleTimer.unref?.();
  }

  /**
   * The idle hide. After an act, the pill first says "agent stopped · its message is in your chat" for STOPPED_NOTE_MS:
   * background style (no glow, no outline), on the pill's own activity line. A call that comes meanwhile ends it (touch, or hold for a read-only one).
   */
  private idleHide(): void {
    if (!this.acted || !this.child || this.paused) { this.forceHide(); return; }
    this.acted = false;
    this.killOutline();
    this.killGlow();
    this.waiting = STOPPED_TEXT;
    this.showActivity();
    this.stoppedTimer = setTimeout(() => {
      this.stoppedTimer = null;
      if (this.pinned || this.paused || this.userHold === 'held') { this.endStoppedNote(); return; }
      // A call still in flight has control: its end re-touches the pill (and ends the note).
      if (this.holds > 0) { this.idleWhileHeld = true; return; }
      this.forceHide();
    }, STOPPED_NOTE_MS);
    this.stoppedTimer.unref?.();
  }

  private endStoppedNote(): void {
    if (this.stoppedTimer) { clearTimeout(this.stoppedTimer); this.stoppedTimer = null; }
    if (this.waiting === STOPPED_TEXT) { this.waiting = null; this.showActivity(); }
  }

  private holds = 0;
  private idleWhileHeld = false;

  /** For the length of a tool call: the pill, if it is up, stays up until the returned release runs. Shows nothing by itself. */
  hold(): () => void {
    this.holds++;
    // Any call, a read-only one included, ends the "agent stopped" note: the agent is working. Only then does the idle
    // countdown start again (the note's own timer is gone); a pill that is hidden or running is left as it is, so a read
    // neither shows the pill nor stretches its idle window (the touch of an act does, mcp-server.ts).
    if (this.waiting === STOPPED_TEXT) { this.touch(); this.acted = true; }
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.holds--;
      if (this.holds === 0 && this.idleWhileHeld) {
        this.idleWhileHeld = false;
        this.touch(); // the idle countdown starts when control is really released
      }
    };
  }

  private exitHookInstalled = false;

  private show(): void {
    if (!this.canShow()) {
      // macOS: the drawer is still compiling (first run after install). Show it
      // as soon as it is ready, if the overlay is still wanted by then.
      if (this.enabled && process.platform === 'darwin') {
        void macOverlayBinary.compile(macScript()).then(bin => {
          if (bin && (this.pinned || this.paused || this.idleTimer)) this.show();
        });
      }
      return;
    }
    this.installExitHook();
    this.spawnPill();
    if (this.paused) {
      // The user's turn (owner, 2026-11-18): the full-screen blue glow, never an outline. A frame round a window says "the
      // agent works in there, carry on": the wrong message when it needs the user (a sign-in page framed invites them to
      // take that window over). The outline stays only where no glow can be drawn (Linux).
      this.spawnGlow();
      if (!this.glowChild) this.spawnOutline();
      return;
    }
    this.spawnOutline();
    this.spawnGlow();
  }

  /** The "control in progress" pill — also the BANNER_STOP / kill-switch source. */
  private spawnPill(): void {
    if (this.child) return;
    let child: ChildProcess;
    let forPause: number | undefined;
    const hosted = this.hostPill() !== null;
    try {
      child = this.spawner(this.paused
        ? { paused: this.paused, app: appLabel(workingIn()?.processName, workingIn()?.appName) }
        : { activity: this.activity = this.turnLabel ?? this.line() });
      // Which pause this pill answers. Its answer counts while that pause is the
      // current one, even if the process already exited (stdout can drain after
      // 'exit'); a pill from an earlier pause can never answer a newer one.
      forPause = this.paused?.id;
    } catch {
      if (hosted) this.builtInPill('the command could not be started');
      return; // cosmetic feature — never let it break control
    }
    this.child = child;
    this.publish();
    if (!this.paused && this.userHold === 'held') send(child, 'HELD ON');   // a pill shown again while held offers Resume
    if (!this.paused && this.turnLabel) send(child, 'ORB paused');            // ...and its orb is stopped
    if (!this.paused && this.rtMic) { send(child, `MIC ${this.rtMic}`); if (this.rtLines) send(child, `LINES ${this.rtLines}`); if (this.rtMenu) send(child, `MENU ${this.rtMenu}`); }   // realtime's state, for a pill drawn again
    const started = Date.now();
    let spoke = false;
    // A write to a pill that already exited is EPIPE on this stream — never an uncaught error.
    child.stdin?.on?.('error', () => { /* the pill is gone */ });
    if (child.stdout) {
      const rl = readline.createInterface({ input: child.stdout });
      rl.on('line', line => {
        const msg = line.trim();
        spoke = true;
        try {
          if (msg === 'BANNER_STOP') { this.onStopRequested?.(); return; }
          // The running pill's Pause / Resume (owner, 2026-11-18): holds every act until Resume, then goes on, no chat step.
          if (forPause === undefined) {
            if (msg === 'BANNER_PAUSE') holdControl('pill');
            else if (msg === 'BANNER_RESUME') releaseHold('pill');
            else if (msg.startsWith('CHOOSE ')) this.menuChoice(msg.slice(7));
            else if (msg === 'LISTEN' && this.rtMic) this.onListen?.();
            return;
          }
          if (this.paused?.id !== forPause) return;
          // Esc in the reply box: give the keyboard back to the user's window (the pill names its app when it knows).
          const refocus = /^BANNER_REFOCUS(?: (\d+))?$/.exec(msg);
          if (refocus) { this.onRefocus?.(refocus[1] ? Number(refocus[1]) : undefined); return; }
          const reply = parseReplyLine(msg);
          const choice = parseChoiceLine(msg);
          if (reply) this.onAnswer?.('reply', reply);
          else if (choice !== null) this.onAnswer?.('choice', undefined, choice);
          else if (ANSWER_LINES[msg]) this.onAnswer?.(ANSWER_LINES[msg]);
        } catch { /* never throw into the rl loop */ }
      });
    }
    child.on('error', () => {
      if (this.child !== child) return;
      this.child = null;
      if (hosted) this.builtInPill('the command could not be started');
      else this.publish();
    });
    // If the pill dies, take the outline down with it so the two never desync
    // into a half-on state (outline without the stop affordance).
    child.on('exit', () => {
      if (this.child !== child) return;
      this.child = null;
      if (hosted && !spoke && Date.now() - started < HOST_PILL_START_MS) this.builtInPill('the command exited at once');
      else {
        this.killOutline(); this.killGlow();
        if (Date.now() - started >= PILL_LIVED_MS) { this.respawnTimes = []; this.respawnGaveUp = false; }   // it stayed up: not a pill that cannot start
        this.revivePill('exit');
      }
    });
  }

  /** The host's pill did not start, while the overlay is wanted: the built-in pill takes its place. */
  private builtInPill(reason: string): void {
    this.dropHostPill(reason);
    this.show();
    if (!this.child) { this.killOutline(); this.killGlow(); } // not drawable here either (or not yet): no outline/glow without its pill
  }

  /** The border around the agent's window — pure visual, click-through, no stdout. It starts with no window. */
  private spawnOutline(): void {
    if (this.outlineChild) return;
    // Beside a host's pill the outline is still the built-in drawer's: without that drawer, the pill shows alone.
    if (!this.ready()) return;
    let child: ChildProcess;
    try {
      child = this.outlineSpawner({ paused: this.paused ?? undefined });
    } catch {
      return; // cosmetic — never let it break control
    }
    this.outlineChild = child;
    this.target = '';
    this.publish();
    child.stdin?.on?.('error', () => { /* the outline is gone */ });
    child.stdout?.on?.('data', d => { if (String(d).includes('OUTLINE_CAPTURABLE')) this.capturable = true; });
    child.on('error', () => { if (this.outlineChild === child) { this.outlineChild = null; this.publish(); } });
    child.on('exit', () => { if (this.outlineChild === child) { this.outlineChild = null; this.publish(); } });
    if (this.working) this.setWorkingWindow(this.working);
  }

  /** The full-screen glow — pure visual, click-through. Running: amber, hidden until `foreground()` raises it. Paused: blue, up. */
  private spawnGlow(): void {
    if (this.glowChild) return;
    let child: ChildProcess;
    try {
      child = this.glowSpawner({ paused: this.paused ?? undefined });
    } catch {
      return; // cosmetic — never let it break control
    }
    this.glowChild = child;
    traceGlow(child, !!this.paused);
    this.publish();
    child.stdin?.on?.('error', () => { /* the glow is gone */ });
    child.stdout?.on?.('data', d => { if (String(d).includes('GLOW_CAPTURABLE')) this.capturable = true; });
    child.on('error', () => { if (this.glowChild === child) { this.glowChild = null; this.publish(); } });
    child.on('exit', () => { if (this.glowChild === child) { this.glowChild = null; this.publish(); } });
    if (this.paused || this.bursts > 0 || this.glowTail) send(child, 'ON'); // paused, or respawned mid-foreground
  }

  // Neither overlay may outlive its owner — an orphaned "control in progress"
  // pill or outline after the daemon stopped would be a lie on screen. kill() is a
  // sync syscall, safe inside an 'exit' handler.
  private installExitHook(): void {
    if (this.exitHookInstalled) return;
    this.exitHookInstalled = true;
    process.on('exit', () => {
      try { this.child?.kill(); } catch { /* gone */ }
      try { this.outlineChild?.kill(); } catch { /* gone */ }
      try { this.glowChild?.kill(); } catch { /* gone */ }
      publishOverlayState({ pids: [], paused: false });
    });
  }

  private killOutline(): void {
    const o = this.outlineChild;
    this.outlineChild = null;
    if (o) {
      try { o.kill(); } catch { /* already gone */ }
    }
    this.publish();
  }

  private killGlow(): void {
    const g = this.glowChild;
    this.glowChild = null;
    if (this.glowTail) clearTimeout(this.glowTail);
    this.glowTail = null;
    this.setMode('background'); // no glow, so no "requires foreground"
    if (g) {
      try { g.kill(); } catch { /* already gone */ }
    }
    this.publish();
  }

  /** Tell the other clawdcursor processes what is on screen (overlay-state.ts). */
  private publish(): void {
    publishOverlayState({ pids: this.overlayPids(), paused: this.paused !== null });
  }

  private killChildren(): void {
    const c = this.child;
    this.child = null;
    if (c) {
      try { c.kill(); } catch { /* already gone */ }
    }
    this.activity = ''; // the next pill is built again from the mode and what the agent was doing
    this.killOutline();
    this.killGlow();
  }

  private forceHide(): void {
    this.clearIdleTimer();
    this.activity = ''; // the next session's pill must not open with this one's last action
    this.acted = false;
    this.base = '';
    this.mode = 'background';
    resetBurstCount(); // ...nor with this one's takeover count
    this.waiting = null;
    this.baseFg = false;
    this.working = undefined; // ...nor its outline on this one's window
    this.paused = null;
    this.onAnswer = undefined;
    this.onRefocus = undefined;
    this.killChildren();
  }

  private clearIdleTimer(): void {
    this.endStoppedNote();
    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
  }

  // ── test hooks ──
  __setSpawnerForTests(s: Spawner): void { this.spawner = s; }
  __setOutlineSpawnerForTests(s: Spawner): void { this.outlineSpawner = s; }
  __setGlowSpawnerForTests(s: Spawner): void { this.glowSpawner = s; }
  __setPlatformEnabledForTests(v: boolean): void { this.enabled = v; this.ready = () => v; this.glowSpawner = () => { throw new Error('no glow unless a test gives one'); }; }
  __resetForTests(): void {
    this.forceHide();
    this.pinned = false;
    this.onStopRequested = undefined;
    this.capturable = process.platform === 'linux';
    this.holds = 0;
    this.idleWhileHeld = false;
    this.bursts = 0;
    this.burstPaused = false;
    this.userHold = null;
    this.turnLabel = null;
    this.hostPillOff = false;
    this.rtMic = ''; this.rtLines = ''; this.rtMenu = ''; this.rtMenuIds = new Set(); this.onChoose = undefined; this.onHeld = undefined; this.onListen = undefined;
    this.respawnTimes = []; this.respawnGaveUp = false;
  }
}

/** A menu row's id: what the pill sends back, and what realtime sends it. */
const MENU_ID = /^[a-z0-9:._-]{1,80}$/;
/** The first n code points: a slice(0, n) can end between the halves of an emoji, which the macOS pill's JSON parser rejects. */
const cut = (s: string, n: number): string => s.length <= n ? s : Array.from(s).slice(0, n).join('');
/**
 * As cut, for text the person reads on the pill: a text over the limit ends on a whole word and "…", never in the middle
 * of a word and never with nothing to say that more followed. (One word longer than half the limit is cut inside.)
 */
export const cutWords = (s: string, n: number): string => {
  const chars = Array.from(s);
  if (chars.length <= n) return s;
  const head = chars.slice(0, n - 1).join('');
  const at = head.lastIndexOf(' ');
  return `${(at >= n / 2 ? head.slice(0, at) : head).replace(/[\s,;:]+$/, '')}…`;
};
/** A thread line on the pill: longer than anything realtime sends whole (its result is at most 300 characters, plus the certainty). */
const MAX_LINE = 600;
/** A reply on the card is at most 2000 characters (pause-gate.ts): so is what is shown of it while it is said. */
const MAX_DRAFT = 2000;
/** One line of the card's title row, at its size. */
const MAX_NOTE = 60;
const text = (v: unknown, max: number): string | null => typeof v === 'string' ? cut(v.replace(/[\r\n]+/g, ' ').trim(), max) : null;
type MenuItem = { line: true } | { id: string; label: string; hint?: string; checked?: boolean; disabled?: boolean; fix?: boolean; children?: MenuItem[] };

function menuItems(raw: unknown, ids: Set<string>, max: number, nested: boolean): MenuItem[] | null {
  if (!Array.isArray(raw) || raw.length > max) return null;
  const out: MenuItem[] = [];
  for (const r of raw) {
    const it = (r ?? {}) as Record<string, unknown>;
    if (it.line === true) { out.push({ line: true }); continue; }
    const label = text(it.label, 60);
    if (typeof it.id !== 'string' || !MENU_ID.test(it.id) || !label) return null;
    const row: MenuItem = { id: it.id, label };
    const hint = text(it.hint, 30);
    if (hint) row.hint = hint;
    if (it.checked === true) row.checked = true;
    if (it.disabled === true) row.disabled = true;
    if (it.fix === true) row.fix = true;
    if (it.children !== undefined) {
      if (nested) return null;   // one level only
      const kids = menuItems(it.children, ids, 20, true);
      if (!kids) return null;
      row.children = kids;
    } else ids.add(it.id);       // a row with children opens in the pill and is never sent back
    out.push(row);
  }
  return out;
}

/** A menu from realtime, cut to what the pill draws; null when it is not one. `ids` are the rows the pill may answer with. */
export function sanitizeMenu(menu: unknown): { menu: { title: string; state: string; kind: 'ok' | 'busy' | 'warn'; items: MenuItem[] }; ids: Set<string> } | null {
  const m = (menu ?? {}) as Record<string, unknown>;
  const title = text(m.title, 60), state = text(m.state, 60);
  if (!title || !state || (m.kind !== 'ok' && m.kind !== 'busy' && m.kind !== 'warn')) return null;
  const ids = new Set<string>();
  const items = menuItems(m.items, ids, 30, false);
  return items ? { menu: { title, state, kind: m.kind, items }, ids } : null;
}

/** Singleton — one banner per process (daemon or stdio MCP server). */
export const controlBanner = new ControlBanner();

// Every synthetic mouse press, drag or scroll first moves the pill out of the way (pointer-guard.ts).
setBeforePointerPress(() => controlBanner.dodge());
setOwnUiPids(() => [...controlBanner.overlayPids(), ...foreignOverlayState().pids]);
// Every guarded input says what it does: the running pill reads "Typing in Edge", not just "in progress".
setOnAgentPoint((x, y) => controlBanner.ghost(x, y));
// A foreground input that has finished counts the tail from its end: a long typeText keeps the glow while it types.
setOnAgentInputDone(method => { if (isForegroundInput(method)) controlBanner.foregroundDone(); });
setOnAgentInput(method => {
  const label = activityLabel(method, workingIn()?.processName, workingIn()?.appName);
  // The foreground-mode signal: only synthetic keyboard and mouse input lands in the foreground window. First, so the
  // pill's line never says the old mode next to the new activity.
  const fg = isForegroundInput(method);
  controlBanner.setWaiting(null);   // an act ends any wait the pill was showing
  if (fg) controlBanner.foreground();
  if (label) controlBanner.setActivity(label, fg);
  controlBanner.setWorkingWindow(workingWindow());
});
// The agent waits (a wait call, an app that is still starting): the pill says "waiting", not a mode.
setOnAgentWait(w => controlBanner.setWaiting(w));
// ...and every R2 burst, for its whole length.
setOnBurst(e => controlBanner.burstEvent(e));
setOnHold(e => controlBanner.holdEvent(e));
// Captures: the overlay is never in one — it excludes itself where the OS can, and steps aside where it cannot.
setBeforeCapture(() => controlBanner.beforeCapture());
