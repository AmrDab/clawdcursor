/**
 * Linux PlatformAdapter — all Linux-specific code lives here.
 *
 * Strategy:
 *   - Mouse + keyboard: nut-js directly (same approach as Windows).
 *   - Screenshot: nut-js screen.grab() (X11) or grim (Wayland) → sharp for PNG encode / resize.
 *   - Screen size: xrandr --query vs nut-js capture size. X11 input works
 *     in physical pixels, so GDK_SCALE / QT_SCALE_FACTOR are NOT a pointer
 *     scale there (they only ever applied on Wayland).
 *   - Windows: wmctrl -lG for listing; xdotool for active-window detection;
 *     process names from /proc/<pid>.
 *   - A11y: AT-SPI via scripts/linux/atspi-bridge.py (read + invoke).
 *   - Clipboard: xclip -selection clipboard (X11 assumption).
 *
 * All tool invocations tolerate missing binaries — if wmctrl/xclip/xdotool
 * are not installed the adapter still loads and methods return empty defaults.
 */

import { beforePointerPress, beforeCapture, isOwnUiPid } from './pointer-guard';
import { execFile, spawn } from 'child_process';
import { promisify } from 'util';
import * as fs from 'fs';
import * as path from 'path';
import {
  mouse,
  keyboard,
  screen as nutScreen,
  Point,
  Button,
  Key,
} from '@nut-tree-fork/nut-js';
import { WaylandBackend } from './wayland-backend';
import { clampRegion, sharpFromGrab, type GrabImage } from './grab-image';
import { detectLinuxEnvironment, waylandScreenSize, grimGrab } from './wayland-screen';
import type {
  PlatformAdapter,
  ScreenSize,
  ScreenshotResult,
  WindowInfo,
  UiElement,
  PermissionStatus,
  PortableKeyCombo,
  Display,
  InvokeAction,
  MouseButton,
  ScrollDirection,
  WaitForElementQuery,
  WindowState,
} from './types';
import { waitForLaunchedWindow, buildAppPredicate, type AppPredicate } from './launch-poll';
import { getPackageRoot } from '../paths';
import { llmSize } from './coord-scale';
import { matchWindows, selectionProblem, describeWindow } from './window-match';
import { sleep } from '../sleep';
import { structuredMissFields, targetOf } from '../core/miss-text';
import { exactFor, noteInexactMiss } from '../core/exact-names';
import { wellFormed } from './mac-ax';
import { modifierOf, splitCombo, type Modifier } from './keys';

const execFileAsync = promisify(execFile);

/** Caller text for atspi-bridge.py: sent on its stdin, never argv (see LinuxAdapter.runAtspi). */
type AtspiText = { name?: string; value?: string; within?: string; window_title?: string };

// Tunables
const TOOL_TIMEOUT_MS = 3_000;
const SCREENSHOT_TIMEOUT_MS = 10_000;
/**
 * AT-SPI tree walks can be slow on big apps — give them a longer budget
 * than the generic tool timeout. Python bridge caps its own traversal at
 * MAX_TREE_NODES to prevent runaway calls.
 */
const A11Y_TIMEOUT_MS = 10_000;

export class LinuxAdapter implements PlatformAdapter {
  readonly platform = 'linux' as const;
  /**
   * Wayland-vs-X11 detection runs at init(). Wayland blocks many X11-era
   * input primitives (global mouse coords, cross-window drag, synthetic
   * modifier injection) — callers use this flag to decide whether to
   * surface graceful "not supported on Wayland" errors instead of silently
   * misfiring through nut-js.
   */
  readonly environment: 'wayland' | 'x11' = detectLinuxEnvironment();

  private screenSize: ScreenSize | null = null;
  private binaryCache = new Map<string, boolean>();
  /** Why the last find came back short, and whether the last tree read was cut (parity with Windows / macOS). */
  lastFindError: PlatformAdapter['lastFindError'] = null;
  lastFindNote: string | null = null;
  lastTreeTruncated = false;
  private lastCursor: { x: number; y: number } | null = null;
  /**
   * Wayland input backend. On X11 this stays `kind:'none'` and all input
   * flows through nut-js. On Wayland, ydotool takes over mouse +
   * keyboard (if present); wtype is a keyboard-only fallback. Without
   * either, we fall through to nut-js (which silently fails) and the
   * adapter's permission probe reports input=false.
   */
  private wayland: WaylandBackend = new WaylandBackend('none');
  /**
   * AT-SPI D-Bus a11y bridge state. The bridge is a
   * self-contained Python script (scripts/linux/atspi-bridge.py) that
   * wraps gi.repository.Atspi. We probe its availability at init —
   * requires python3 + python3-gi + gir1.2-atspi-2.0. When unavailable
   * every a11y method returns a safe empty response.
   */
  private atspiAvailable = false;
  private atspiScript = '';

  async init(): Promise<void> {
    mouse.config.mouseSpeed = 2000;
    mouse.config.autoDelayMs = 0;
    keyboard.config.autoDelayMs = 0;

    await Promise.all([
      this.hasBinary('wmctrl'),
      this.hasBinary('xdotool'),
      this.hasBinary('xclip'),
      this.hasBinary('xrandr'),
      this.hasBinary('xdg-open'),
      // Wayland-era replacements — detected here so the routing
      // decisions at init time are fast.
      this.hasBinary('ydotool'),
      this.hasBinary('wtype'),
      this.hasBinary('wl-copy'),
    ]);

    if (this.environment === 'wayland') {
      this.wayland = await WaylandBackend.detect(name => this.hasBinary(name));
    }

    // Probe the AT-SPI bridge. Two conditions must be met:
    // python3 must be on PATH, AND `from gi.repository import Atspi` must
    // succeed (requires python3-gi + gir1.2-atspi-2.0). We run the probe
    // with a short timeout so boots stay snappy when neither is installed.
    this.atspiScript = path.resolve(getPackageRoot(), 'scripts', 'linux', 'atspi-bridge.py');
    if (await this.hasBinary('python3')) {
      try {
        await execFileAsync(
          'python3',
          ['-c', 'import gi; gi.require_version("Atspi","2.0"); from gi.repository import Atspi'],
          { timeout: 2_000 },
        );
        this.atspiAvailable = true;
      } catch {
        // Probe failed — gi.repository.Atspi isn't installed. Keep stubs.
        this.atspiAvailable = false;
      }
    }

    await this.getScreenSize().catch(() => null);
  }

  // ─── PERMISSIONS ──────────────────────────────────────────────────

  async checkPermissions(): Promise<PermissionStatus> {
    // X11: implicit user-level input access. Wayland: synthetic-input APIs
    // are blocked by compositors unless the user runs ydotool (kernel
    // uinput daemon).
    // Accessibility: whether the AT-SPI bridge
    // is available — true when python3 + python3-gi + gir1.2-atspi-2.0
    // are installed and the probe at init() succeeded.
    if (this.environment === 'wayland') {
      const canInject = await this.hasBinary('ydotool');
      return { input: canInject, accessibility: this.atspiAvailable, screenRecording: true };
    }
    return { input: true, accessibility: this.atspiAvailable, screenRecording: true };
  }

  // ─── DISPLAY ──────────────────────────────────────────────────────

  async getScreenSize(): Promise<ScreenSize> {
    if (this.screenSize) return this.screenSize;

    // Prefer xrandr for logical geometry — matches mouse coordinate space.
    let logicalWidth = 0;
    let logicalHeight = 0;
    try {
      const { stdout } = await execFileAsync('xrandr', ['--query'], {
        timeout: TOOL_TIMEOUT_MS,
      });
      // Match "primary AxB" first; else the first "connected AxB+x+y" entry.
      const primary = stdout.match(/\bconnected\s+primary\s+(\d+)x(\d+)/);
      const first = stdout.match(/\bconnected(?:\s+primary)?\s+(\d+)x(\d+)/);
      const m = primary ?? first;
      if (m) {
        logicalWidth = parseInt(m[1], 10) || 0;
        logicalHeight = parseInt(m[2], 10) || 0;
      }
    } catch {
      /* xrandr missing or failed — fall through to nut-js */
    }

    // Physical dimensions — nut-js screen.grab returns hardware pixels.
    let physicalWidth = logicalWidth;
    let physicalHeight = logicalHeight;
    if (this.environment === 'wayland') {
      // nut-js screen calls are fatal on Wayland (see wayland-screen.ts) —
      // ask the compositor instead when XWayland's xrandr gave nothing.
      if (!logicalWidth) {
        const ws = await waylandScreenSize();
        if (ws) {
          logicalWidth = ws.logicalWidth;
          logicalHeight = ws.logicalHeight;
          physicalWidth = ws.physicalWidth;
          physicalHeight = ws.physicalHeight;
        }
      }
    } else {
      try {
        const w = await nutScreen.width();
        const h = await nutScreen.height();
        if (w > 0 && h > 0) {
          physicalWidth = w;
          physicalHeight = h;
        }
      } catch {
        /* nut-js unavailable — keep logical dims as physical */
      }
    }

    if (!logicalWidth) logicalWidth = physicalWidth;
    if (!logicalHeight) logicalHeight = physicalHeight;

    // HiDPI hints from desktop environment env vars — Wayland only. X11 has
    // no global logical scaling: xdotool / nut-js / XTest all address
    // physical pixels, so GDK_SCALE=2 on a 1920x1080 X server used to report
    // dpiRatio 2 / 3840x2160 and every coordinate click landed at half the
    // target. (Xft.dpi is a font scale, not a pointer-space scale either.)
    const gdkScale = parseInt(process.env.GDK_SCALE || '1', 10);
    const qtScale = parseFloat(process.env.QT_SCALE_FACTOR || '1');
    const envScale = this.environment === 'wayland'
      ? Math.max(
        Number.isFinite(gdkScale) ? gdkScale : 1,
        Number.isFinite(qtScale) ? qtScale : 1,
        1,
      )
      : 1;

    let dpiRatio = 1;
    if (physicalWidth > 0 && logicalWidth > 0 && physicalWidth > logicalWidth) {
      dpiRatio = physicalWidth / logicalWidth;
    } else if (envScale > 1) {
      dpiRatio = envScale;
      // Derive physical dims from env scale when xrandr/nut didn't disagree.
      if (physicalWidth === logicalWidth) {
        physicalWidth = Math.round(logicalWidth * envScale);
        physicalHeight = Math.round(logicalHeight * envScale);
      }
    }

    this.screenSize = {
      physicalWidth,
      physicalHeight,
      logicalWidth,
      logicalHeight,
      dpiRatio,
    };
    return this.screenSize;
  }

  async listDisplays(): Promise<Display[]> {
    // xrandr --query lists every connected output with geometry.
    if (!(await this.hasBinary('xrandr'))) {
      const size = await this.getScreenSize();
      return [{
        index: 0,
        label: 'Primary',
        primary: true,
        bounds: { x: 0, y: 0, width: size.logicalWidth, height: size.logicalHeight },
        physicalSize: { width: size.physicalWidth, height: size.physicalHeight },
        dpiRatio: size.dpiRatio,
      }];
    }
    try {
      const { stdout } = await execFileAsync('xrandr', ['--query'], {
        timeout: TOOL_TIMEOUT_MS,
      });
      const displays: Display[] = [];
      // Match lines like: "HDMI-1 connected primary 1920x1080+0+0 ..."
      const re = /^(\S+)\s+connected\s+(primary\s+)?(\d+)x(\d+)\+(-?\d+)\+(-?\d+)/gm;
      let m: RegExpExecArray | null;
      let idx = 0;
      const size = await this.getScreenSize();
      while ((m = re.exec(stdout)) !== null) {
        const [, name, primaryFlag, w, h, x, y] = m;
        const width = parseInt(w, 10);
        const height = parseInt(h, 10);
        displays.push({
          index: idx++,
          label: name,
          primary: !!primaryFlag,
          bounds: {
            x: parseInt(x, 10),
            y: parseInt(y, 10),
            width,
            height,
          },
          physicalSize: {
            width: Math.round(width * size.dpiRatio),
            height: Math.round(height * size.dpiRatio),
          },
          dpiRatio: size.dpiRatio,
        });
      }
      if (displays.length === 0) {
        // xrandr present but parsed nothing — single-display fallback.
        return [{
          index: 0,
          label: 'Primary',
          primary: true,
          bounds: { x: 0, y: 0, width: size.logicalWidth, height: size.logicalHeight },
          physicalSize: { width: size.physicalWidth, height: size.physicalHeight },
          dpiRatio: size.dpiRatio,
        }];
      }
      // Ensure exactly one primary — prefer xrandr's flag; fallback to index 0.
      if (!displays.some(d => d.primary)) displays[0].primary = true;
      return displays;
    } catch {
      const size = await this.getScreenSize();
      return [{
        index: 0,
        label: 'Primary',
        primary: true,
        bounds: { x: 0, y: 0, width: size.logicalWidth, height: size.logicalHeight },
        physicalSize: { width: size.physicalWidth, height: size.physicalHeight },
        dpiRatio: size.dpiRatio,
      }];
    }
  }

  async screenshot(opts?: { maxWidth?: number; displayIndex?: number; region?: { x: number; y: number; width: number; height: number } }): Promise<ScreenshotResult> {
    const img = await this.grabScreen();
    let pipeline = sharpFromGrab(img);

    let width = img.width;
    let height = img.height;
    let scaleFactor = 1;
    let origin: { x: number; y: number } | undefined;

    if (opts?.region) {
      // A region (screen px) is cut out of the grab, as on Windows.
      const r = clampRegion(opts.region, img.width, img.height);
      pipeline = pipeline.extract(r);
      width = r.width;
      height = r.height;
      origin = { x: r.left, y: r.top };
    } else if (opts?.displayIndex !== undefined) {
      // Display index → crop to that display's bounds (xrandr geometry).
      // Any index, 0 included: xrandr may list a non-primary output first.
      const displays = await this.listDisplays();
      const target = displays[opts.displayIndex];
      if (target) {
        const r = target.dpiRatio || 1;
        const left = Math.max(0, Math.round(target.bounds.x * r));
        const top = Math.max(0, Math.round(target.bounds.y * r));
        const w = Math.max(1, Math.min(Math.round(target.bounds.width * r), img.width - left));
        const h = Math.max(1, Math.min(Math.round(target.bounds.height * r), img.height - top));
        pipeline = pipeline.extract({ left, top, width: w, height: h });
        width = w;
        height = h;
      }
    }

    // maxWidth caps the LONG edge (and area) — see llmScale.
    const fit = opts?.maxWidth ? llmSize(width, height, opts.maxWidth) : null;
    if (fit && fit.scale > 1) {
      scaleFactor = fit.scale;
      pipeline = pipeline.resize(fit.width, fit.height, { fit: 'fill' });
      width = fit.width;
      height = fit.height;
    }

    const buffer = await pipeline.png().toBuffer();
    // Release raw RGBA buffer now that sharp has consumed it.
    (img as any).data = null;
    return { buffer, width, height, scaleFactor, ...(origin ? { origin } : {}) };
  }

  private async grabScreen(): Promise<GrabImage> {
    await beforeCapture(); // clawdcursor's own pill must not be in the capture
    // Wayland: nut-js would open X11 and die (see wayland-screen.ts); grim or an honest error.
    if (this.environment === 'wayland') {
      return await this.withTimeout(grimGrab(), SCREENSHOT_TIMEOUT_MS, 'grim');
    }
    return await this.withTimeout(
      nutScreen.grab() as unknown as Promise<GrabImage>,
      SCREENSHOT_TIMEOUT_MS,
      'nut-js screen.grab',
    );
  }

  // ─── WINDOWS ──────────────────────────────────────────────────────

  async listWindows(): Promise<WindowInfo[]> {
    if (!(await this.hasBinary('wmctrl'))) return [];
    try {
      // -l -G -p: <id> <desktop> <pid> <x> <y> <w> <h> <host> <title...>
      const { stdout } = await execFileAsync('wmctrl', ['-l', '-G', '-p'], {
        timeout: TOOL_TIMEOUT_MS,
      });
      return await this.withClientOrigins(this.parseWmctrlOutput(stdout).filter(w => !isOwnUiPid(w.processId)));
    } catch {
      return [];
    }
  }

  /**
   * wmctrl -G adds the window-manager frame offset to the origin a second
   * time (openbox: a Save dialog whose client sits at 413,139 came back as
   * 414,159), which pushed dialog elements "off the active window". One
   * `xwininfo -root -tree` gives every window's real absolute origin.
   */
  private async withClientOrigins(windows: WindowInfo[]): Promise<WindowInfo[]> {
    if (!windows.length || !(await this.hasBinary('xwininfo'))) return windows;
    let tree: string;
    try {
      ({ stdout: tree } = await execFileAsync('xwininfo', ['-root', '-tree'], { timeout: TOOL_TIMEOUT_MS }));
    } catch {
      return windows;
    }
    const origin = new Map<number, { x: number; y: number }>();
    for (const line of tree.split('\n')) {
      const m = line.match(/^\s*(0x[0-9a-f]+)\s.*\s\d+x\d+[+-]-?\d+[+-]-?\d+\s+\+?(-?\d+)\+?(-?\d+)\s*$/i);
      if (m) origin.set(parseInt(m[1], 16), { x: parseInt(m[2], 10), y: parseInt(m[3], 10) });
    }
    for (const w of windows) {
      const o = typeof w.handle === 'number' ? origin.get(w.handle) : undefined;
      if (o) w.bounds = { ...w.bounds, x: o.x, y: o.y };
    }
    return windows;
  }

  async getActiveWindow(): Promise<WindowInfo | null> {
    // xdotool gives us the active window id directly; we cross-reference wmctrl
    // for title/pid/bounds.
    const all = await this.listWindows();
    if (!all.length) return null;

    if (await this.hasBinary('xdotool')) {
      try {
        const { stdout } = await execFileAsync('xdotool', ['getactivewindow'], {
          timeout: TOOL_TIMEOUT_MS,
        });
        const id = parseInt(stdout.trim(), 10);
        if (Number.isFinite(id)) {
          const match = all.find(w => typeof w.handle === 'number' && w.handle === id);
          if (match) return match;
        }
      } catch {
        /* fall through */
      }
    }
    // No way to ask: the first listed window is a guess, and says so (a guess must not block input, core/control.ts).
    return all[0] ? { ...all[0], guessed: true } : null;
  }

  /** Why the last focusWindow returned false. Taken once. */
  private focusFailure: string | null = null;
  takeFocusFailure(): string | null {
    const f = this.focusFailure;
    this.focusFailure = null;
    return f;
  }

  /** What the last focusWindow / setWindowState acted on, or why it did not: the reply names the window. Taken once. */
  private windowNote: string | null = null;
  takeWindowNote(): string | null {
    const n = this.windowNote;
    this.windowNote = null;
    return n;
  }

  async focusWindow(query: { processName?: string; processId?: number; title?: string }): Promise<boolean> {
    this.focusFailure = null;
    this.windowNote = null;
    if (!(await this.hasBinary('wmctrl'))) {
      this.focusFailure = 'Focusing a window needs wmctrl, which is not installed — install it with your package manager.';
      return false;
    }

    // Prefer pid-based focus when we know it (wmctrl -i -a expects window id,
    // not pid, so we find the matching id from the list first).
    try {
      const windows = await this.listWindows();
      // Every given field must match one window (AND); several matches are listed, not guessed between.
      const matches = matchWindows(windows, query);
      // A title that several windows hold is a guess, so it is an error that lists them. An app named alone (a pid or a
      // process name) means "bring that app up": its first window, named in the reply.
      if (matches.length > 1 && query.title) { this.focusFailure = selectionProblem(query, matches); return false; }
      const match = matches[0];

      if (match?.handle !== undefined) {
        const handleHex = typeof match.handle === 'number'
          ? '0x' + match.handle.toString(16)
          : String(match.handle);
        await execFileAsync('wmctrl', ['-i', '-a', handleHex], { timeout: TOOL_TIMEOUT_MS });
        this.windowNote = `Focused window ${describeWindow(match)}.`;
        return true;
      }

      // wmctrl -a takes the first window whose title contains the text: only when the title is the whole selector.
      if (query.title && query.processId === undefined && !query.processName) {
        await execFileAsync('wmctrl', ['-a', query.title], { timeout: TOOL_TIMEOUT_MS });
        return true;
      }
      this.focusFailure = 'No open window matches the given process or title.';
      return false;
    } catch (err) {
      this.focusFailure = err instanceof Error ? err.message : String(err);
      return false;
    }
  }

  async setWindowState(
    state: WindowState,
    query?: { processName?: string; processId?: number; title?: string },
  ): Promise<boolean> {
    this.windowNote = null;
    if (!(await this.hasBinary('wmctrl'))) return false;
    const target = await this.resolveWindowHandle(query);
    if (!target) return false;
    const named = this.resolvedWindow;

    try {
      if (state === 'maximize') {
        await execFileAsync('wmctrl', ['-i', '-r', target, '-b', 'add,maximized_vert,maximized_horz'], { timeout: TOOL_TIMEOUT_MS });
      } else if (state === 'minimize') {
        await execFileAsync('wmctrl', ['-i', '-r', target, '-b', 'add,hidden'], { timeout: TOOL_TIMEOUT_MS });
      } else if (state === 'normal') {
        // Remove maximize + hidden so the window returns to its original bounds.
        await execFileAsync('wmctrl', ['-i', '-r', target, '-b', 'remove,maximized_vert,maximized_horz,hidden'], { timeout: TOOL_TIMEOUT_MS });
        // Clearing _NET_WM_STATE_HIDDEN alone leaves an iconified window
        // iconified (WM_STATE stays Iconic). Activating it is what makes the
        // WM map it again — same path focus-by-title takes.
        await execFileAsync('wmctrl', ['-i', '-a', target], { timeout: TOOL_TIMEOUT_MS });
      } else if (state === 'close') {
        // wmctrl -i -c sends _NET_CLOSE_WINDOW to that window id — the app can prompt / refuse. By id: wmctrl -c <text>
        // closes the first window whose title contains the text, which can be another app's.
        await execFileAsync('wmctrl', ['-i', '-c', target], { timeout: TOOL_TIMEOUT_MS });
        // A sent request is not a closed window: give it a moment and look.
        const who = named ? describeWindow(named) : 'the window';
        await sleep(1000);
        const stillOpen = (await this.listWindows()).some(w => typeof w.handle === 'number' && '0x' + w.handle.toString(16) === target);
        this.windowNote = stillOpen
          ? `Sent close to ${who}, but it is still open after 1 s (it may be asking to save or confirm: look at the screen).`
          : `Closed ${who}.`;
        return true;
      }
      if (named) this.windowNote = `${state === 'minimize' ? 'Minimized' : state === 'maximize' ? 'Maximized' : 'Restored'} window ${describeWindow(named)}.`;
      return true;
    } catch {
      return false;
    }
  }

  async setWindowBounds(
    bounds: { x?: number; y?: number; width?: number; height?: number },
    query?: { processName?: string; processId?: number; title?: string },
  ): Promise<boolean> {
    if (!(await this.hasBinary('wmctrl'))) return false;
    const target = await this.resolveWindowHandle(query);
    if (!target) return false;

    try {
      // A maximized window ignores the new size (live: width stayed 1920 after
      // a maximize → restore cycle left MAXIMIZED_HORZ set). An explicit
      // resize means "this size", so drop the maximized state first.
      await execFileAsync('wmctrl', ['-i', '-r', target, '-b', 'remove,maximized_vert,maximized_horz'], { timeout: TOOL_TIMEOUT_MS }).catch(() => undefined);
      const windows = await this.listWindows();
      const current = windows.find(w => typeof w.handle === 'number' && '0x' + w.handle.toString(16) === target);
      const cur = current?.bounds ?? { x: 0, y: 0, width: 0, height: 0 };
      const x = bounds.x ?? cur.x;
      const y = bounds.y ?? cur.y;
      const w = bounds.width ?? cur.width;
      const h = bounds.height ?? cur.height;
      // wmctrl -e format: gravity,x,y,width,height — 0 = default gravity.
      await execFileAsync('wmctrl', ['-i', '-r', target, '-e', `0,${x},${y},${w},${h}`], { timeout: TOOL_TIMEOUT_MS });
      return true;
    } catch {
      return false;
    }
  }

  /** The window the last resolveWindowHandle picked (null for the active window, or none). */
  private resolvedWindow: WindowInfo | null = null;

  private async resolveWindowHandle(query?: { processName?: string; processId?: number; title?: string }): Promise<string | null> {
    this.resolvedWindow = null;
    if (!query) {
      if (await this.hasBinary('xdotool')) {
        try {
          const { stdout } = await execFileAsync('xdotool', ['getactivewindow'], {
            timeout: TOOL_TIMEOUT_MS,
          });
          const id = parseInt(stdout.trim(), 10);
          if (Number.isFinite(id)) return '0x' + id.toString(16);
        } catch { /* fall through */ }
      }
      return null;
    }

    // Every given field must match (AND), into ONE window. None or several: said, with the candidates, never a guess.
    const matches = matchWindows(await this.listWindows(), query);
    if (matches.length !== 1) {
      if (query.processId !== undefined || query.processName || query.title) this.windowNote = selectionProblem(query, matches);
      return null;
    }
    const match = matches[0];
    if (typeof match.handle === 'number') {
      this.resolvedWindow = match;
      return '0x' + match.handle.toString(16);
    }
    return null;
  }

  // ─── ACCESSIBILITY ────────────────────────────────────────────────
  //
  // AT-SPI D-Bus bridge. When available (python3 + python3-gi + Atspi),
  // we spawn `atspi-bridge.py` to answer getUiTree / findElements /
  // getFocusedElement / waitForElement / invokeElement. The script emits
  // JSON with the same UiElement shape used on Windows / macOS; raw AT-SPI
  // role names are normalized here (see ATSPI_ROLE_MAP). When the bridge
  // isn't available, every method returns a safe empty response.

  async getUiTree(processId?: number): Promise<UiElement[]> {
    this.lastTreeTruncated = false;
    if (!this.atspiAvailable) return [];
    try {
      // Default to the active window when the caller omits a pid, so an
      // unscoped read_screen targets the focused app (parity with the Windows
      // adapter) instead of walking the whole desktop tree.
      const scope = await this.a11yScope(processId);
      const { stdout } = await this.runAtspi(['--cmd', 'get-tree', ...scope.args], scope.text, { timeout: A11Y_TIMEOUT_MS });
      const data = JSON.parse(stdout) as { elements?: any[]; truncated?: boolean };
      this.lastTreeTruncated = data.truncated === true;
      const raw = Array.isArray(data.elements) ? data.elements : [];
      return this.offsetWindowRelative(raw, raw.map(this.normalizeAtspiElement));
    } catch (err) {
      // A read that timed out or crashed is not an empty window: an empty result sends the agent to "custom canvas" and pixels.
      const e = err as { killed?: boolean; code?: unknown; message?: string };
      const timedOut = e?.killed === true || e?.code === 'ETIMEDOUT';
      throw new Error(timedOut ? `UI tree read timed out after ${A11Y_TIMEOUT_MS}ms` : `UI tree read failed: ${e?.message ?? String(err)}`, { cause: err });
    }
  }

  async findElements(query: { name?: string; controlType?: string; processId?: number }): Promise<UiElement[]> {
    this.lastFindError = null;
    this.lastFindNote = null;
    if (!this.atspiAvailable) return [];
    try {
      const args = ['--cmd', 'find'];
      // A role-only find searches in the bridge too (its search budget and its partial report), not an unfiltered walk.
      if (query.controlType) args.push(`--role=${atspiRoleQuery(query.controlType)}`);
      // Without a pid the bridge guesses the app (focused-descendant
      // heuristic, else the first app on the bus) and searched the wrong
      // one. Scope to the foreground window like Windows / macOS do.
      const scope = await this.a11yScope(query.processId);
      const { stdout } = await this.runAtspi([...args, ...scope.args], { ...scope.text, name: query.name || undefined }, {
        timeout: A11Y_TIMEOUT_MS,
      });
      const data = JSON.parse(stdout) as { elements?: any[]; partial?: boolean; reason?: string };
      let raw = Array.isArray(data.elements) ? data.elements : [];
      // The bridge cut its search: no hits is a large window, not "nothing there"; some hits is not the whole list.
      if (data.partial === true) {
        this.lastFindError = 'partial';
        this.lastFindNote = raw.length === 0
          ? `Not found in the part of this window the accessibility search covered (it stopped at its ${cutReason(data.reason)})`
          : `This list is incomplete: the accessibility search stopped at its ${cutReason(data.reason)}. Narrow it with name, controlType or processId`;
      }
      // Role filter runs here, on the NORMALIZED role, so "Button" matches a
      // "push button" and "Edit" matches a "text" entry. Raw AT-SPI role
      // substrings still match for callers that pass them.
      if (query.controlType) {
        const want = query.controlType.replace(/^ControlType\./, '').toLowerCase();
        raw = raw.filter(el => {
          const rawRole = String(el?.controlType ?? '').toLowerCase();
          return normalizeAtspiRole(rawRole).toLowerCase() === want || rawRole.includes(want);
        });
      }
      return this.offsetWindowRelative(raw, raw.map(this.normalizeAtspiElement));
    } catch (err) {
      // A bridge that failed or timed out is not "no match" — say which (Windows does the same).
      this.lastFindError = (err as { killed?: boolean })?.killed || /timed? ?out|ETIMEDOUT/i.test(String((err as Error)?.message ?? err))
        ? 'timeout' : 'error';
      return [];
    }
  }

  /**
   * Bridge scope: the caller's pid, else the foreground window's pid, else —
   * for a window that sets no _NET_WM_PID (wmctrl reports pid 0) — its
   * title. Left unscoped, the bridge guessed and read a different app.
   */
  private async a11yScope(processId?: number): Promise<{ args: string[]; text: AtspiText }> {
    if (typeof processId === 'number') return { args: ['--process-id', String(processId)], text: {} };
    const fg = await this.getActiveWindow().catch(() => null);
    if (fg?.processId) return { args: ['--process-id', String(fg.processId)], text: {} };
    if (!fg?.title) return { args: [], text: {} };
    // Another app's window with the same title (xcalc and GNOME Calculator
    // are both "Calculator") must not be taken for this one: exclude it.
    const others = (await this.listWindows().catch(() => [] as WindowInfo[]))
      .filter(w => w.processId && w.title === fg.title && w.handle !== fg.handle)
      .map(w => w.processId);
    return {
      args: others.length ? ['--exclude-pids', [...new Set(others)].join(',')] : [],
      text: { window_title: fg.title },
    };
  }

  /**
   * Run atspi-bridge.py. Caller text (an element name, the value set_value writes — a password entry's too — `within`,
   * the window title) goes to it as one JSON object on STDIN (`--args-stdin`), never argv: argv is readable by every
   * process on the machine (`ps`, /proc/<pid>/cmdline) while the bridge runs. On stdin, a name starting with '-'
   * ("--Select--") cannot be read by argparse as an option either.
   */
  private runAtspi(args: string[], text: AtspiText, opts: { timeout: number; maxBuffer?: number }): Promise<{ stdout: string }> {
    const fields = Object.entries(text).filter(([, v]) => v !== undefined);
    const argv = [this.atspiScript, ...args, ...(fields.length ? ['--args-stdin'] : [])];
    return new Promise((resolve, reject) => {
      const child = execFile('python3', argv, opts, (err, stdout) => (err ? reject(err) : resolve({ stdout: String(stdout ?? '') })));
      // The bridge may exit (or be killed at the timeout) before it has read everything: a closed pipe is not our error.
      child.stdin?.on('error', () => { /* reported by the exit callback */ });
      child.stdin?.end(fields.length ? JSON.stringify(Object.fromEntries(fields.map(([k, v]) => [k, wellFormed(v!)]))) : '');
    });
  }

  /**
   * Elements the bridge flagged `coordType:'window'` (toolkit returned
   * window-relative extents — GTK4 on X11 answers zeros for SCREEN) are
   * shifted by the origin of the owning window as wmctrl reports it. Only
   * done when the bridge says so; screen-space elements are untouched.
   */
  private async offsetWindowRelative(raw: any[], els: UiElement[]): Promise<UiElement[]> {
    if (!raw.some(r => r?.coordType === 'window')) return els;
    const windows = await this.listWindows().catch(() => [] as WindowInfo[]);
    const active = await this.getActiveWindow().catch(() => null);
    raw.forEach((r, i) => {
      if (r?.coordType !== 'window') return;
      const el = els[i];
      if (el.offscreen && el.bounds.width === 0) return;
      const pid = typeof r.processId === 'number' ? r.processId : undefined;
      const win = (active && active.processId === pid ? active : undefined)
        ?? windows.find(w => w.processId === pid);
      if (!win) return;
      el.bounds = { ...el.bounds, x: el.bounds.x + win.bounds.x, y: el.bounds.y + win.bounds.y };
    });
    return els;
  }

  async getFocusedElement(): Promise<UiElement | null> {
    this.lastFindError = null;
    this.lastFindNote = null;
    if (!this.atspiAvailable) return null;
    try {
      // Scoped to the foreground app: toolkits keep FOCUSED on the last
      // widget of inactive apps, so an unscoped search answered with another
      // app's element.
      const scope = await this.a11yScope();
      const { stdout } = await this.runAtspi(['--cmd', 'focused', ...scope.args], scope.text, { timeout: A11Y_TIMEOUT_MS });
      const data = JSON.parse(stdout) as { element?: any; partial?: boolean; reason?: string };
      if (!data.element) {
        // The bridge ran out of its search budget before finding the focus: not "nothing is focused".
        if (data.partial === true) {
          this.lastFindError = 'partial';
          this.lastFindNote = `No focused element in the part of this window the accessibility search covered (it stopped at its ${cutReason(data.reason)})`;
        }
        return null;
      }
      const [el] = await this.offsetWindowRelative([data.element], [this.normalizeAtspiElement(data.element)]);
      return el;
    } catch {
      return null;
    }
  }

  /** The active window's document (or focused editor) text through AT-SPI — no keystrokes, no selection, no clipboard. */
  async getPageText(): Promise<{ text: string; name?: string } | null> {
    if (!this.atspiAvailable) return null;
    try {
      const scope = await this.a11yScope();
      const { stdout } = await this.runAtspi(['--cmd', 'page-text', ...scope.args], scope.text, {
        timeout: A11Y_TIMEOUT_MS, maxBuffer: 64 * 1024 * 1024,
      });
      const data = JSON.parse(stdout) as { text?: unknown; name?: unknown };
      return typeof data.text === 'string' && data.text.trim()
        ? { text: data.text, name: typeof data.name === 'string' ? data.name : undefined }
        : null;
    } catch {
      return null;
    }
  }

  async invokeElement(query: {
    name?: string;
    controlType?: string;
    /** Not supported here (AT-SPI has none); an id-only query is refused. */
    automationId?: string;
    processId?: number;
    action?: InvokeAction;
    value?: string;
    within?: string;
  }): Promise<{
    success: boolean;
    bounds?: { x: number; y: number; width: number; height: number };
    data?: Record<string, unknown>;
  }> {
    if (!this.atspiAvailable) return { success: false };
    // AT-SPI has no AutomationId: an id-only query would search with no filter, so it is refused, not run.
    if (!query.name && query.automationId) return { success: false, data: { error: 'an automationId cannot be looked up on this platform: pass the element name' } };
    try {
      const args = ['--cmd', 'invoke', '--action', query.action ?? 'click'];
      // A step of a batch acts only on an element named exactly that (core/exact-names.ts).
      if (exactFor(query.action ?? 'click')) args.push('--exact');
      if (query.controlType) args.push(`--role=${atspiRoleQuery(query.controlType)}`);
      const scope = await this.a11yScope(query.processId);
      const { stdout } = await this.runAtspi([...args, ...scope.args], {
        ...scope.text,
        name: query.name || undefined,
        within: query.within || undefined,
        value: query.value,   // '' is a value: it clears the field
      }, { timeout: A11Y_TIMEOUT_MS });
      const result = JSON.parse(stdout);
      const bounds = result?.bounds && typeof result.bounds.x === 'number' && !isIntMin(result.bounds.x)
        ? result.bounds : undefined;
      const data: Record<string, unknown> = {};
      if (result?.value !== undefined) data.value = result.value;
      // get-value: `readable` — the value itself was read ("" is an empty field); `secure` — a password entry, value withheld.
      if (typeof result?.readable === 'boolean') data.readable = result.readable;
      if (result?.secure === true) data.secure = true;
      if (result?.toggleState !== undefined) data.toggleState = result.toggleState;
      if (result?.toggleChanged !== undefined) data.toggleChanged = result.toggleChanged;
      // select: the item's own state, read back after the act.
      if (typeof result?.selected === 'boolean') data.selected = result.selected;
      // The element acted on (the bridge's pick), not the name asked for.
      if (result?.success === true && targetOf(result.target)) data.target = targetOf(result.target);
      // e.g. "exists but is not visible on screen" — say why, not just "missed".
      if (result?.success !== true && typeof result?.error === 'string') data.error = result.error;
      if (result?.success !== true) Object.assign(data, structuredMissFields(result));
      noteInexactMiss(query.name, data);
      return {
        success: result?.success === true,
        ...(bounds ? { bounds } : {}),
        ...(Object.keys(data).length ? { data } : {}),
      };
    } catch (err) {
      // A bridge timeout is not "element not found": the agent must hear it, and not retry the act blind.
      const e = err as { killed?: boolean; code?: unknown };
      if (e?.killed === true || e?.code === 'ETIMEDOUT') throw new Error(`invoke timed out after ${A11Y_TIMEOUT_MS}ms`, { cause: err });
      return { success: false };
    }
  }

  /** AT-SPI Component.scroll_to on the named element — see atspi-bridge.py `scroll-into-view`. */
  async scrollIntoView(query: {
    name?: string; processId?: number; windowHandle?: number | string;
    bounds?: { x: number; y: number; width: number; height: number };
  }): Promise<{ success: boolean; method?: string; bounds?: { x: number; y: number; width: number; height: number }; name?: string; role?: string; error?: string }> {
    if (!this.atspiAvailable) return { success: false, error: 'AT-SPI is not available' };
    if (!query.name?.trim()) return { success: false, error: 'scrolling needs the element\'s name on this platform' };
    try {
      const args = ['--cmd', 'scroll-into-view'];
      // Where the element was last seen picks the nearest of several of the same name; the active window's origin puts
      // window-relative extents in the same (screen) space.
      if (query.bounds) args.push('--bounds', [query.bounds.x, query.bounds.y, query.bounds.width, query.bounds.height].map(Math.round).join(','));
      const fg = await this.getActiveWindow().catch(() => null);
      if (fg) {
        // The window the element was seen in must still be the active one (the bridge searches the active window).
        if (query.windowHandle !== undefined && fg.handle !== undefined && String(fg.handle) !== String(query.windowHandle)) {
          return { success: false, error: 'the active window is no longer the one the element was seen in' };
        }
        args.push('--origin', `${Math.round(fg.bounds.x)},${Math.round(fg.bounds.y)}`);
      }
      const scope = await this.a11yScope(query.processId);
      const { stdout } = await this.runAtspi([...args, ...scope.args], { ...scope.text, name: query.name }, { timeout: A11Y_TIMEOUT_MS });
      const result = JSON.parse(stdout);
      const b = result?.bounds;
      return {
        success: result?.success === true,
        ...(typeof result?.method === 'string' ? { method: result.method } : {}),
        ...(result?.success === true && typeof result?.name === 'string' ? { name: result.name } : {}),
        ...(result?.success === true && typeof result?.role === 'string' ? { role: result.role } : {}),
        ...(result?.success === true && b && typeof b.x === 'number' && !isIntMin(b.x) && b.width > 0 ? { bounds: b } : {}),
        ...(typeof result?.error === 'string' ? { error: result.error } : {}),
      };
    } catch (err) {
      return { success: false, error: (err as Error)?.message ?? 'the scroll call failed' };
    }
  }

  async waitForElement(query: WaitForElementQuery, timeoutMs: number): Promise<UiElement | null> {
    if (!this.atspiAvailable) return null;
    const interval = query.intervalMs ?? 250;
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const hits = await this.findElements({
        name: query.name, controlType: query.controlType, processId: query.processId,
      });
      if (hits.length > 0) return hits[0];
      await this.delay(interval);
    }
    return null;
  }

  /**
   * Normalize one element record from the Python bridge into the shared
   * UiElement shape used by the Windows + macOS adapters. Missing bounds
   * default to zero; missing state flags pass through as undefined.
   */
  private normalizeAtspiElement = (raw: any): UiElement => {
    const enabled = typeof raw?.enabled === 'boolean' ? raw.enabled : undefined;
    const rawRole = typeof raw?.controlType === 'string' ? raw.controlType : '';
    let bounds = raw?.bounds ?? { x: 0, y: 0, width: 0, height: 0 };
    let offscreen = raw?.offscreen;
    // Children scrolled out of a viewport report INT_MIN extents. Don't
    // publish those as coordinates — flag the element offscreen instead.
    if (isIntMin(bounds.x) || isIntMin(bounds.y)) {
      bounds = { x: 0, y: 0, width: 0, height: 0 };
      offscreen = true;
    }
    return {
      name: raw?.name ?? '',
      controlType: normalizeAtspiRole(rawRole),
      subrole: rawRole || undefined,
      secure: rawRole === 'password text' ? true : undefined,
      bounds,
      value: typeof raw?.value === 'string' ? raw.value : undefined,
      ...(raw?.readable === true ? { readable: true } : {}),
      enabled,
      focused: raw?.focused,
      selected: raw?.selected,
      ...(raw?.checked === true || raw?.checked === false || raw?.checked === 'mixed' ? { checked: raw.checked } : {}),
      ...(raw?.expandable === true ? { expandable: true, expanded: raw?.expanded === true } : {}),
      disabled: enabled === false ? true : undefined,
      busy: raw?.busy,
      offscreen,
      automationId: raw?.automationId ?? undefined,
      ...(typeof raw?.help === 'string' && raw.help ? { help: raw.help } : {}),
      processId: typeof raw?.processId === 'number' ? raw.processId : undefined,
      ...(raw?.inDocument === true ? { inDocument: true } : {}),
    };
  };

  // ─── INPUT (mouse) ────────────────────────────────────────────────

  private toNutButton(button?: MouseButton): Button {
    if (button === 'right') return Button.RIGHT;
    if (button === 'middle') return Button.MIDDLE;
    return Button.LEFT;
  }

  async mouseClick(x: number, y: number, opts?: { button?: MouseButton; count?: number }): Promise<void> {
    await beforePointerPress(); // clawdcursor's own pill must not be under the click
    const count = opts?.count ?? 1;
    const btn = opts?.button ?? 'left';
    // Wayland: ydotool handles both move + click.
    if (this.wayland.canMouse()) {
      await this.wayland.mouseMoveAbsolute(x, y);
      this.lastCursor = { x, y };
      await this.delay(30);
      await this.wayland.mouseClick(btn, count);
      return;
    }
    this.requireWaylandInput('mouse');
    // X11: nut-js.
    await mouse.setPosition(new Point(x, y));
    this.lastCursor = { x, y };
    await this.delay(30);
    const nutBtn = this.toNutButton(btn);
    for (let i = 0; i < count; i++) {
      if (nutBtn === Button.RIGHT) await mouse.rightClick();
      else if (nutBtn === Button.MIDDLE) {
        await mouse.pressButton(Button.MIDDLE);
        await this.delay(30);
        await mouse.releaseButton(Button.MIDDLE);
      } else {
        await mouse.click(Button.LEFT);
      }
      if (i < count - 1) await this.delay(50);
    }
  }

  async mouseMove(x: number, y: number): Promise<void> {
    if (this.wayland.canMouse()) {
      await this.wayland.mouseMoveAbsolute(x, y);
      this.lastCursor = { x, y };
      return;
    }
    await mouse.setPosition(new Point(x, y));
    this.lastCursor = { x, y };
  }

  async mouseMoveRelative(dx: number, dy: number): Promise<void> {
    if (this.wayland.canMouse()) {
      // ydotool supports relative move natively.
      await this.wayland.mouseMoveRelative(dx, dy);
      if (this.lastCursor) {
        this.lastCursor = { x: this.lastCursor.x + dx, y: this.lastCursor.y + dy };
      }
      return;
    }
    // On X11, nut-js getPosition() works. Without ydotool on Wayland it
    // returns (0,0) — we degrade to the cached target from our last
    // mouseMove / mouseClick.
    if (this.environment === 'x11') {
      try {
        const pos = await mouse.getPosition();
        const nx = Math.round(pos.x + dx);
        const ny = Math.round(pos.y + dy);
        await mouse.setPosition(new Point(nx, ny));
        this.lastCursor = { x: nx, y: ny };
        return;
      } catch { /* fall through */ }
    }
    if (this.lastCursor) {
      const nx = this.lastCursor.x + dx;
      const ny = this.lastCursor.y + dy;
      await mouse.setPosition(new Point(nx, ny));
      this.lastCursor = { x: nx, y: ny };
    }
    // No cache, no query — silently no-op rather than warp the cursor to (0,0).
  }

  async mouseDrag(x1: number, y1: number, x2: number, y2: number): Promise<void> {
    await beforePointerPress(); // clawdcursor's own pill must not be under the click
    if (this.wayland.canMouse()) {
      await this.wayland.mouseMoveAbsolute(x1, y1);
      this.lastCursor = { x: x1, y: y1 };
      await this.delay(50);
      await this.wayland.mouseDown('left');
      await this.delay(80);
      const steps = Math.max(8, Math.floor(Math.hypot(x2 - x1, y2 - y1) / 18));
      for (let i = 1; i <= steps; i++) {
        const t = i / steps;
        const nx = Math.round(x1 + (x2 - x1) * t);
        const ny = Math.round(y1 + (y2 - y1) * t);
        await this.wayland.mouseMoveAbsolute(nx, ny);
        this.lastCursor = { x: nx, y: ny };
        await this.delay(10);
      }
      await this.wayland.mouseUp('left');
      return;
    }
    // X11 path: nut-js.
    await mouse.setPosition(new Point(x1, y1));
    this.lastCursor = { x: x1, y: y1 };
    await this.delay(50);
    await mouse.pressButton(Button.LEFT);
    await this.delay(80);
    const steps = Math.max(8, Math.floor(Math.hypot(x2 - x1, y2 - y1) / 18));
    for (let i = 1; i <= steps; i++) {
      const t = i / steps;
      const nx = Math.round(x1 + (x2 - x1) * t);
      const ny = Math.round(y1 + (y2 - y1) * t);
      await mouse.setPosition(new Point(nx, ny));
      this.lastCursor = { x: nx, y: ny };
      await this.delay(10);
    }
    await mouse.releaseButton(Button.LEFT);
  }

  async mouseScroll(x: number, y: number, direction: ScrollDirection, amount: number = 3): Promise<void> {
    await beforePointerPress(); // clawdcursor's own pill must not be under the click
    if (this.wayland.canMouse()) {
      await this.wayland.mouseMoveAbsolute(x, y);
      this.lastCursor = { x, y };
      await this.delay(30);
      await this.wayland.mouseScroll(direction, amount);
      return;
    }
    await mouse.setPosition(new Point(x, y));
    this.lastCursor = { x, y };
    await this.delay(30);
    if (direction === 'down') await mouse.scrollDown(amount);
    else if (direction === 'up') await mouse.scrollUp(amount);
    else {
      // Horizontal: xdotool uses buttons 6 (left) / 7 (right) for horizontal wheel.
      // Fall back to Shift+wheel where xdotool is missing.
      if (await this.hasBinary('xdotool')) {
        const btn = direction === 'left' ? '6' : '7';
        try {
          for (let i = 0; i < amount; i++) {
            await execFileAsync('xdotool', ['click', btn], { timeout: TOOL_TIMEOUT_MS });
          }
          return;
        } catch { /* fall through */ }
      }
      await keyboard.pressKey(Key.LeftShift);
      try {
        if (direction === 'left') await mouse.scrollUp(amount);
        else await mouse.scrollDown(amount);
      } finally {
        await keyboard.releaseKey(Key.LeftShift);
      }
    }
  }

  async mouseDown(button?: MouseButton): Promise<void> {
    await beforePointerPress(); // clawdcursor's own pill must not be under the click
    if (this.wayland.canMouse()) {
      await this.wayland.mouseDown(button ?? 'left');
      return;
    }
    this.requireWaylandInput('mouse');
    await mouse.pressButton(this.toNutButton(button));
  }

  async mouseUp(button?: MouseButton): Promise<void> {
    if (this.wayland.canMouse()) {
      await this.wayland.mouseUp(button ?? 'left');
      return;
    }
    this.requireWaylandInput('mouse');
    await mouse.releaseButton(this.toNutButton(button));
  }

  // ─── INPUT (keyboard) ─────────────────────────────────────────────

  /** Wayland typing helpers (ydotool / wtype) take the text as an argument: visible to other processes. */
  typingIsPrivate(): boolean {
    return !this.wayland.canKeyboard();
  }

  async typeText(text: string): Promise<void> {
    if (!text) return;
    if (this.wayland.canKeyboard()) {
      await this.wayland.typeText(text);
      return;
    }
    this.requireWaylandInput('keyboard');
    if (await this.xdotoolType(text)) return;
    await keyboard.type(text);
  }

  /**
   * Type through xdotool when it is installed. nut-js drops Shift on symbols under X11: "ada@example.com A!#" arrived as
   * "ada2example.com A13" (perception eval 2026-11-05, Xvfb + Mousepad/Chrome). The text goes on stdin (`--file -`), not
   * argv, so other processes cannot read it. False only when xdotool never started, so the caller falls back to nut-js;
   * a failure after it started throws, because part of the text may already be typed and a retry would type it twice.
   */
  private async xdotoolType(text: string): Promise<boolean> {
    if (!(await this.hasBinary('xdotool'))) return false;
    return new Promise((resolve, reject) => {
      const child = execFile('xdotool', ['type', '--delay', '12', '--file', '-'],
        { timeout: 10_000 + text.length * 50 }, err => {
          if (!err) resolve(true);
          else if ((err as NodeJS.ErrnoException).code === 'ENOENT') resolve(false);
          else reject(new Error(`xdotool type failed part-way: ${err.message}`));
        });
      child.stdin?.on('error', () => { /* reported by the exit callback */ });
      child.stdin?.end(text);
    });
  }

  /**
   * On a Wayland session with no input tool for it (ydotool for the mouse, ydotool or wtype for keys) nut-js reaches no
   * window: its events are dropped by the compositor and the call would say it was done. Said instead, before anything is sent.
   */
  private requireWaylandInput(kind: 'mouse' | 'keyboard'): void {
    if (this.environment !== 'wayland') return;
    throw new Error(kind === 'mouse'
      ? 'No input backend on this Wayland session: clicking needs ydotool with ydotoold running. Nothing was sent.'
      : 'No input backend on this Wayland session: typing and key presses need ydotool (with ydotoold running) or wtype. Nothing was sent.');
  }

  async keyPress(combo: PortableKeyCombo): Promise<void> {
    if (!combo) return;
    if (this.wayland.canKeyboard()) {
      await this.wayland.keyPress(combo);
      return;
    }
    this.requireWaylandInput('keyboard');

    // Literal "+" — can't split on it.
    if (combo === '+') {
      await this.typeText('+');
      return;
    }

    const parts = splitCombo(combo);
    const keyName = parts[parts.length - 1];
    const modNames = parts.slice(0, -1);

    const modKeys = modNames.map(m => {
      const k = this.resolveModifier(m);
      if (k === null) throw new Error(`Unknown key: "${m}"`);
      return k;
    });
    let mainKey = this.resolveKey(keyName);
    // The plus key in a chord ("ctrl++"): Shift and the = key, as on a US layout.
    if (mainKey === null && keyName === '+' && modKeys.length > 0) { modKeys.push(Key.LeftShift); mainKey = Key.Equal; }

    if (mainKey === null) {
      // A single printable character with no Key entry ("*", "!") is typed
      // (same as the Windows adapter's TYPE_CHAR). Anything else is an
      // unknown key name — refuse it like Windows / macOS do instead of
      // typing the name as text and reporting "Pressed notarealkey".
      if (modKeys.length === 0 && keyName.length === 1) {
        await this.typeText(keyName);
        return;
      }
      throw new Error(`Unknown key: "${keyName}"`);
    }

    // A failed press is an error the caller sees, and the keys are released either way: a press that failed part-way
    // must not leave Ctrl held.
    try {
      await keyboard.pressKey(...modKeys, mainKey);
    } finally {
      await keyboard.releaseKey(...modKeys, mainKey);
    }
  }

  async keyDown(key: PortableKeyCombo): Promise<void> {
    if (this.wayland.canKeyboard()) {
      await this.wayland.keyDown(key);
      return;
    }
    this.requireWaylandInput('keyboard');
    const lower = key.trim().toLowerCase();
    const modKey = this.resolveModifier(lower);
    if (modKey !== null) {
      await keyboard.pressKey(modKey);
      return;
    }
    const k = this.resolveKey(lower.length === 1 ? lower : lower);
    if (k !== null) {
      await keyboard.pressKey(k);
      return;
    }
    // Printable char without nut-js Key mapping — type it (no hold semantics).
    if (key.length === 1) {
      await this.typeText(key);
      return;
    }
    throw new Error(`Unknown key: "${key}"`);   // a chord or an unknown name: nothing was held
  }

  async keyUp(key: PortableKeyCombo): Promise<void> {
    if (this.wayland.canKeyboard()) {
      await this.wayland.keyUp(key);
      return;
    }
    this.requireWaylandInput('keyboard');
    const lower = key.trim().toLowerCase();
    const modKey = this.resolveModifier(lower);
    if (modKey !== null) {
      await keyboard.releaseKey(modKey);
      return;
    }
    const k = this.resolveKey(lower.length === 1 ? lower : lower);
    if (k !== null) {
      await keyboard.releaseKey(k);
      return;
    }
    // A single printable char with no key mapping: no-op — nothing was held. Anything else (a chord, an unknown name)
    // is an error: the caller must not believe a key was released (pointer-guard.ts held keys).
    if ([...key.trim()].length !== 1) throw new Error(`Unknown key: "${key}"`);
  }

  private resolveModifier(name: string): Key | null {
    const m = modifierOf(name, 'linux');
    return m ? NUT_MODIFIER[m] : null;
  }

  private resolveKey(name: string): Key | null {
    if (!name) return null;
    const lower = name.toLowerCase();

    // A modifier pressed on its own ("super" opens the launcher on most DEs).
    const mod = this.resolveModifier(lower);
    if (mod !== null) return mod;
    const named = LINUX_SPECIAL_KEYS[lower];
    if (named !== undefined) return named;

    // Single printable char: letters a-z, digits 0-9, a few punctuation.
    if (name.length === 1) {
      const code = name.toUpperCase().charCodeAt(0);
      if (code >= 65 && code <= 90) {
        const keyName = name.toUpperCase() as keyof typeof Key;
        const k = Key[keyName];
        if (typeof k === 'number') return k as Key;
      }
      if (code >= 0x30 && code <= 0x39) {
        const keyName = `Num${name}` as keyof typeof Key;
        const k = Key[keyName];
        if (typeof k === 'number') return k as Key;
      }
      const punct = PUNCTUATION_KEYS[name];
      if (punct !== undefined) return punct;
    }

    return null;
  }

  // ─── CLIPBOARD ────────────────────────────────────────────────────

  async readClipboard(): Promise<string> {
    // Prefer wl-paste on Wayland; xclip on X11. Fall through when neither
    // is installed — clipboard is best-effort, same contract as macOS.
    if (this.environment === 'wayland' && (await this.hasBinary('wl-paste'))) {
      try {
        const { stdout } = await execFileAsync('wl-paste', ['--no-newline'], { timeout: TOOL_TIMEOUT_MS });
        return stdout;
      } catch { return ''; }
    }
    if (!(await this.hasBinary('xclip'))) return '';
    try {
      const { stdout } = await execFileAsync(
        'xclip',
        ['-selection', 'clipboard', '-o'],
        { timeout: TOOL_TIMEOUT_MS },
      );
      return stdout;
    } catch {
      return '';
    }
  }

  async writeClipboard(text: string): Promise<void> {
    const tool =
      this.environment === 'wayland' && (await this.hasBinary('wl-copy')) ? 'wl-copy'
      : (await this.hasBinary('xclip')) ? 'xclip' : null;
    if (!tool) return;
    const args = tool === 'wl-copy' ? [] : ['-selection', 'clipboard'];
    await new Promise<void>((resolve) => {
      try {
        // xclip / wl-copy fork a child that keeps serving the selection
        // after the parent exits. With stdout/stderr piped, that child holds
        // the pipes open so 'close' never fires and every write waited the
        // full TOOL_TIMEOUT_MS (`type` does two writes → 6s per call).
        // Don't inherit pipes and resolve on 'exit'; the fork must stay
        // alive — it IS the clipboard — so never kill it on success.
        const proc = spawn(tool, args, { stdio: ['pipe', 'ignore', 'ignore'] });
        const timer = setTimeout(() => {
          proc.kill();
          resolve();
        }, TOOL_TIMEOUT_MS);
        proc.on('exit', () => {
          clearTimeout(timer);
          resolve();
        });
        proc.on('error', () => {
          clearTimeout(timer);
          resolve();
        });
        proc.stdin.write(text);
        proc.stdin.end();
      } catch {
        resolve();
      }
    });
  }

  // ─── APPS ─────────────────────────────────────────────────────────

  async launchApp(
    name: string,
    opts?: {
      alwaysNewInstance?: boolean;
      url?: string;
      cwd?: string;
      uwpAppId?: string;
      searchTerm?: string;
      /** Nothing to change here: a name is only ever an executable on PATH or a .desktop entry (xdg-open is for URLs and paths). */
      nameOnly?: boolean;
      /** The app's known process names (PlatformAdapter.launchApp). */
      processNames?: readonly string[];
    },
  ): Promise<{ pid?: number; title?: string; handle?: number | string }> {
    // uwpAppId is Windows-only — ignore on Linux. searchTerm currently has no
    // universal Linux launcher to drive (krunner / Activities / wmenu vary
    // by DE), so we simply accept it for interface parity.
    void opts?.uwpAppId;
    void opts?.searchTerm;
    // eslint-disable-next-line no-control-regex -- intentional: reject control chars that could escape shell quoting
    if (/[\r\n\t\x00-\x1f]/.test(name)) {
      throw new Error('launchApp: illegal characters in app name');
    }
    // `xdg-open` with a target (open_file / open_url / open_uri) is the desktop's opener, not an app to find.
    if (name === 'xdg-open' && opts?.url) return this.xdgOpen(opts.url, opts.cwd);
    // Snapshot windows BEFORE any spawn so the post-launch diff-and-poll
    // helper can ignore them. Reused for the idempotency check.
    let windowsBefore: readonly WindowInfo[] = [];
    try {
      windowsBefore = await this.listWindows();
    } catch {
      // Non-fatal — empty before-set is a safe default.
    }

    // Idempotency: check for an existing window before spawning.
    // Linux doesn't have macOS's "open -a" activation semantics, so a
    // second spawn of the same binary would normally create a second
    // instance. Focus the existing one and return its pid instead.
    // Which windows are this app's: by identity (launch-poll.ts) — the process is the name asked for, one of the
    // app's known process names, or the program its desktop entry runs ("calculator" → gnome-calculator). Never a
    // window whose title or process name merely contains the name: "mail" is not a browser window titled "Gmail".
    const entry = opts?.url ? null : resolveDesktopEntry(name);
    const entryExec = path.posix.basename(entry?.argv[0] ?? '');
    const isApp = buildAppPredicate(name, {
      processNames: [...(opts?.processNames ?? []), ...(entryExec && !LAUNCH_WRAPPERS.has(entryExec) ? [entryExec] : [])],
    });
    if (!opts?.alwaysNewInstance && !opts?.url) {
      const existing = windowsBefore.find(isApp);
      if (existing) {
        await this.focusWindow({ processId: existing.processId }).catch(() => {});
        return { pid: existing.processId, title: existing.title, handle: existing.handle };
      }
    }

    // 1) Try the bare executable name directly (detached so it survives us).
    const directArgs: string[] = [];
    if (opts?.url) directArgs.push(opts.url);
    const direct = await this.spawnDetached(name, directArgs, opts?.cwd);
    if (direct.ok) return this.verifySpawned(name, isApp, windowsBefore, direct.pid);

    // 2) A desktop name: "calculator" → org.gnome.Calculator.desktop's Exec
    // (gnome-calculator). xdg-open cannot launch an app by name, so this used
    // to spawn xdg-open, wait out the 8 s poll and still report "Launched".
    if (entry) {
      const viaEntry = await this.spawnDetached(entry.argv[0], entry.argv.slice(1), opts?.cwd);
      if (viaEntry.ok) return this.verifySpawned(name, isApp, windowsBefore, viaEntry.pid);
    }

    // 3) Fallback to xdg-open — only for what it can open: URLs and paths.
    const target = opts?.url ?? name;
    if ((opts?.url || /[/:]/.test(name)) && await this.hasBinary('xdg-open')) {
      const fallback = await this.spawnDetached('xdg-open', [target], opts?.cwd);
      if (fallback.ok) {
        // xdg-open's PID isn't the eventual app's PID — drop the spawn pid
        // and rely on the predicate. A URL may land in an existing browser
        // window, so no window here is not proof of failure.
        const match = await this.findSpawnedWindow(isApp, windowsBefore);
        return match ?? {};
      }
    }

    throw new Error(`launchApp: no executable or desktop entry named "${name}"`);
  }

  /**
   * After spawning `pid`: its window, else `{ pid }` while the process is
   * still starting, else an error — a process that exited without a window
   * did not launch anything.
   */
  private async verifySpawned(
    name: string,
    isApp: AppPredicate,
    windowsBefore: readonly WindowInfo[],
    pid?: number,
  ): Promise<{ pid?: number; title?: string; handle?: number | string }> {
    const match = await this.findSpawnedWindow(isApp, windowsBefore, pid);
    if (match) return match;
    if (pid && isProcessAlive(pid)) return { pid };
    throw new Error(`launchApp: "${name}" exited and no window appeared`);
  }

  /**
   * After a launch, wait for the new window to surface using diff-and-poll.
   * A fixed delay then a single scan lost slow-starting apps (Electron-based
   * apps, Java apps, Wine apps).
   *
   * Linux's `spawn(name, …)` directly produces the target app's PID (unlike
   * Windows / macOS where the spawn target is a launcher), so when `pid` is
   * supplied the helper will preferentially match it — fastest and most
   * reliable when the binary spawns its own window.
   */
  private async findSpawnedWindow(
    isApp: AppPredicate,
    windowsBefore: readonly WindowInfo[],
    pid?: number,
  ): Promise<{ pid?: number; title?: string; handle?: number | string } | null> {
    const win = await waitForLaunchedWindow(
      windowsBefore,
      () => this.listWindows(),
      isApp,
      { spawnPid: pid },
    );
    return win
      // A window with no _NET_WM_PID reports pid 0: the process we spawned is it.
      ? { pid: win.processId || pid, title: win.title, handle: win.handle }
      : null;
  }

  /**
   * `xdg-open <target>`: the target is one argv element (no shell). xdg-open hands the target to its handler and
   * exits, so it used to be judged as an app that "exited and no window appeared" — a failure reported for a file
   * that had opened. Its exit status is the answer: 0 = handed over; anything else is thrown with what it means.
   * Still running after a few seconds (a desktop where it runs the handler itself) counts as handed over.
   * No window is claimed: which app answers is not known here.
   */
  private xdgOpen(target: string, cwd?: string): Promise<{ pid?: number; title?: string; handle?: number | string }> {
    const why: Record<number, string> = {
      1: 'bad arguments', 2: 'the file does not exist', 3: 'a required tool was not found', 4: 'no application could open it',
    };
    return new Promise((resolve, reject) => {
      let proc: ReturnType<typeof spawn>;
      try {
        proc = spawn('xdg-open', [target], { detached: true, stdio: 'ignore', cwd });
      } catch (err) {
        reject(new Error(`launchApp: xdg-open could not be started (${err instanceof Error ? err.message : String(err)})`));
        return;
      }
      const timer = setTimeout(() => { try { proc.unref(); } catch { /* */ } resolve({}); }, 3_000);
      proc.on('error', (err: Error) => { clearTimeout(timer); reject(new Error(`launchApp: xdg-open could not be started (${err.message})`)); });
      proc.on('exit', (code: number | null) => {
        clearTimeout(timer);
        if (code === 0) resolve({});
        else reject(new Error(`launchApp: xdg-open could not open "${target}" (${why[code ?? -1] ?? 'it was stopped'}, exit ${code})`));
      });
    });
  }

  private spawnDetached(cmd: string, args: string[], cwd?: string): Promise<{ ok: boolean; pid?: number }> {
    return new Promise((resolve) => {
      try {
        const proc = spawn(cmd, args, { detached: true, stdio: 'ignore', cwd });
        let settled = false;

        // "error" fires synchronously-ish for ENOENT.
        proc.on('error', () => {
          if (!settled) {
            settled = true;
            resolve({ ok: false });
          }
        });

        // If it launches cleanly, we get a pid immediately.
        setImmediate(() => {
          if (settled) return;
          if (proc.pid) {
            settled = true;
            try { proc.unref(); } catch { /* */ }
            resolve({ ok: true, pid: proc.pid });
          } else {
            settled = true;
            resolve({ ok: false });
          }
        });
      } catch {
        resolve({ ok: false });
      }
    });
  }

  // ─── INTERNAL HELPERS ─────────────────────────────────────────────

  private async hasBinary(name: string): Promise<boolean> {
    const cached = this.binaryCache.get(name);
    if (cached !== undefined) return cached;
    try {
      await execFileAsync('command', ['-v', name], { timeout: 1_500, shell: '/bin/sh' });
      this.binaryCache.set(name, true);
      return true;
    } catch {
      try {
        await execFileAsync('which', [name], { timeout: 1_500 });
        this.binaryCache.set(name, true);
        return true;
      } catch {
        this.binaryCache.set(name, false);
        return false;
      }
    }
  }

  private parseWmctrlOutput(stdout: string): WindowInfo[] {
    const results: WindowInfo[] = [];
    for (const rawLine of stdout.split('\n')) {
      const line = rawLine.trim();
      if (!line) continue;

      // With -l -G -p: windowId desktop pid x y width height host title...
      const parts = line.split(/\s+/);
      if (parts.length < 9) continue;

      const windowId = parseInt(parts[0], 16);
      const desktop = parseInt(parts[1], 10);
      const pid = parseInt(parts[2], 10);
      const x = parseInt(parts[3], 10);
      const y = parseInt(parts[4], 10);
      const w = parseInt(parts[5], 10);
      const h = parseInt(parts[6], 10);
      // parts[7] = host; title is everything after.
      const title = parts.slice(8).join(' ');

      if (!title || title === 'Desktop') continue;

      results.push({
        title,
        // wmctrl doesn't expose the process name; resolve it from /proc so
        // focus-by-processName / app_running assertions can match.
        processName: Number.isFinite(pid) ? processNameFromProc(pid) : '',
        processId: Number.isFinite(pid) ? pid : 0,
        bounds: {
          x: Number.isFinite(x) ? x : 0,
          y: Number.isFinite(y) ? y : 0,
          width: Number.isFinite(w) ? w : 0,
          height: Number.isFinite(h) ? h : 0,
        },
        // wmctrl -l -G -p doesn't report minimized state directly; desktop=-1 is "all",
        // not minimized. Minimized windows still appear in this list.
        isMinimized: desktop === -1 ? false : false,
        handle: Number.isFinite(windowId) ? windowId : undefined,
      });
    }
    return results;
  }

  private withTimeout<T>(p: Promise<T>, ms: number, label: string): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms);
      p.then(v => { clearTimeout(timer); resolve(v); })
       .catch(e => { clearTimeout(timer); reject(e); });
    });
  }

  private delay(ms: number): Promise<void> {
    return new Promise(r => setTimeout(r, ms));
  }
}

/**
 * Process name for a pid from /proc: argv[0]'s basename (not truncated to
 * 15 chars like `comm` — "gnome-calculator" would otherwise come back as
 * "gnome-calculato"), falling back to comm. '' when unreadable.
 */
function processNameFromProc(pid: number): string {
  let comm = '';
  try {
    comm = fs.readFileSync(`/proc/${pid}/comm`, 'utf8').trim();
  } catch { /* cmdline alone */ }
  try {
    const parts = fs.readFileSync(`/proc/${pid}/cmdline`, 'utf8').split('\0').filter(Boolean);
    if (parts.length === 1 && /\s/.test(parts[0])) {
      // Chromium rewrites its cmdline into ONE space-joined string, so the
      // basename of "/opt/google/chrome/chrome --user-data-dir=/x/cdp-profile
      // --no-first-run" came out as "cdp-profile --no-first-run …". Take the
      // first word when comm (truncated to 15 chars) confirms it, else comm.
      const first = path.posix.basename(parts[0].split(/\s/)[0]);
      if (comm) return first.startsWith(comm) ? first : comm;
    }
    if (parts[0]) return path.posix.basename(parts[0]);
  } catch { /* fall through to comm */ }
  return comm;
}

function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException)?.code === 'EPERM';
  }
}

/** XDG application dirs, user first (a user entry shadows a system one). */
function desktopEntryDirs(): string[] {
  const home = process.env.HOME || '';
  const dataHome = process.env.XDG_DATA_HOME || path.posix.join(home, '.local/share');
  const dataDirs = (process.env.XDG_DATA_DIRS || '/usr/local/share:/usr/share').split(':').filter(Boolean);
  return [
    dataHome, ...dataDirs,
    path.posix.join(home, '.local/share/flatpak/exports/share'), '/var/lib/flatpak/exports/share',
    '/var/lib/snapd/desktop',
  ].map(d => path.posix.join(d, 'applications'));
}

/** Programs a desktop entry's Exec starts the app THROUGH: their name says nothing about whose window it is. */
const LAUNCH_WRAPPERS = new Set(['env', 'sh', 'bash', 'flatpak', 'snap', 'python', 'python3', 'java', 'gtk-launch', 'xdg-open']);

/**
 * An app name → the argv of the .desktop entry it names: `Name=` equal to it
 * (case-insensitive) first, else a desktop id equal to it or ending in
 * `.<name>` ("calculator" → org.gnome.Calculator). Field codes (%U …) are
 * dropped. null when nothing matches.
 */
function resolveDesktopEntry(name: string): { id: string; argv: string[] } | null {
  const want = name.trim().toLowerCase();
  if (!want) return null;
  let byId: { id: string; argv: string[] } | null = null;
  const seen = new Set<string>();
  for (const dir of desktopEntryDirs()) {
    let files: string[];
    try {
      files = fs.readdirSync(dir).filter(f => f.endsWith('.desktop'));
    } catch {
      continue;
    }
    for (const file of files) {
      if (seen.has(file)) continue;
      seen.add(file);
      let text: string;
      try {
        text = fs.readFileSync(path.posix.join(dir, file), 'utf8');
      } catch {
        continue;
      }
      // Only the [Desktop Entry] group — [Desktop Action …] groups have their own Name/Exec.
      const group = (text.split(/^\[Desktop Entry\][^\n]*$/m)[1] ?? '').split(/^\[/m)[0];
      const key = (k: string) => group.match(new RegExp(`^${k}\\s*=\\s*(.*)$`, 'm'))?.[1].trim() ?? '';
      if (key('Type') !== 'Application' || key('Hidden') === 'true') continue;
      const argv = splitDesktopExec(key('Exec'));
      if (!argv.length) continue;
      const id = file.slice(0, -'.desktop'.length);
      if (key('Name').toLowerCase() === want) return { id, argv };
      const lid = id.toLowerCase();
      if (!byId && (lid === want || lid.endsWith(`.${want}`))) byId = { id, argv };
    }
  }
  return byId;
}

/** Desktop-entry Exec → argv: double-quote aware, field codes removed. */
function splitDesktopExec(exec: string): string[] {
  const argv: string[] = [];
  for (const m of exec.matchAll(/"((?:[^"\\]|\\.)*)"|(\S+)/g)) {
    const raw = m[1] !== undefined ? m[1].replace(/\\(.)/g, '$1') : m[2];
    if (/^%[a-zA-Z]$/.test(raw)) continue;
    argv.push(raw.replace(/%%/g, '%'));
  }
  return argv;
}

/** AT-SPI reports INT_MIN extents for children scrolled out of a viewport. */
function isIntMin(v: unknown): boolean {
  return typeof v === 'number' && v <= -2147483648;
}

/**
 * AT-SPI role name → the UIA-style control-type vocabulary the shared
 * layers already understand (ui-map-normalize ROLE_MAP, find_button,
 * compile_ui). Unlisted roles are PascalCased ("desktop frame" →
 * "DesktopFrame") so they never carry spaces.
 */
const ATSPI_ROLE_MAP: Record<string, string> = {
  'push button': 'Button', 'toggle button': 'Button', 'button': 'Button',
  'menu item': 'MenuItem', 'check menu item': 'MenuItem', 'radio menu item': 'MenuItem',
  'check box': 'CheckBox', 'radio button': 'RadioButton',
  'text': 'Edit', 'entry': 'Edit', 'password text': 'Edit', 'editable text': 'Edit',
  'combo box': 'ComboBox', 'spin button': 'Spinner',
  'label': 'Text', 'static': 'Text', 'heading': 'Text', 'paragraph': 'Text', 'caption': 'Text',
  'link': 'Hyperlink', 'hyperlink': 'Hyperlink',
  'list': 'List', 'list box': 'List', 'list item': 'ListItem',
  'tree': 'Tree', 'tree item': 'TreeItem', 'tree table': 'Tree',
  'table': 'Table', 'table row': 'Row', 'table cell': 'Cell', 'column header': 'Header', 'row header': 'Header',
  'page tab': 'TabItem', 'page tab list': 'Tab',
  'image': 'Image', 'icon': 'Image',
  'frame': 'Window', 'window': 'Window', 'dialog': 'Window', 'file chooser': 'Window', 'alert': 'Window',
  'panel': 'Pane', 'filler': 'Pane', 'viewport': 'Pane', 'scroll pane': 'Pane', 'split pane': 'Pane',
  'section': 'Group', 'grouping': 'Group',
  'menu': 'Menu', 'menu bar': 'MenuBar', 'popup menu': 'Menu',
  'tool bar': 'ToolBar', 'status bar': 'StatusBar', 'separator': 'Separator',
  'scroll bar': 'ScrollBar', 'slider': 'Slider', 'progress bar': 'ProgressBar',
  'document text': 'Document', 'document frame': 'Document', 'document web': 'Document',
  'application': 'Application', 'canvas': 'Pane', 'drawing area': 'Pane',
};

function normalizeAtspiRole(rawRole: string): string {
  const lower = rawRole.trim().toLowerCase();
  if (!lower) return '';
  const mapped = ATSPI_ROLE_MAP[lower];
  if (mapped) return mapped;
  return lower.split(/\s+/).map(w => w[0].toUpperCase() + w.slice(1)).join('');
}

/** Why the bridge cut a search, for the note: 'depth limit' | 'element budget' | 'time limit' | 'result limit'. */
function cutReason(reason: unknown): string {
  return reason === 'depth limit' || reason === 'time limit' || reason === 'element budget' || reason === 'result limit' ? reason : 'element budget';
}

/**
 * Inverse for the bridge's raw-role substring filter: a normalized name the
 * caller passes ("Button", "ControlType.Edit") → raw AT-SPI roles ("a|b").
 * Unknown names pass through lowercased.
 */
function atspiRoleQuery(controlType: string): string {
  const want = controlType.replace(/^ControlType\./, '').toLowerCase();
  // EVERY raw role that maps here, as "a|b|c" alternatives: Edit is "text"
  // (GTK text view) AND "entry" (Chrome / GTK fields) AND "password text".
  // Only the shortest used to be sent, so Edit never matched a Chrome field.
  const raws = Object.entries(ATSPI_ROLE_MAP)
    .filter(([, v]) => v.toLowerCase() === want)
    .map(([k]) => k)
    .sort((a, b) => a.length - b.length);
  return raws.length ? raws.join('|') : want;
}

const NUT_MODIFIER: Record<Modifier, Key> = { ctrl: Key.LeftControl, shift: Key.LeftShift, alt: Key.LeftAlt, super: Key.LeftSuper };

// Named-key table — lowercase lookup, maps to nut-js Key enum.
const LINUX_SPECIAL_KEYS: Record<string, Key> = {
  'return': Key.Return, 'enter': Key.Enter,
  'tab': Key.Tab,
  'space': Key.Space, 'spacebar': Key.Space,
  'backspace': Key.Backspace,
  'delete': Key.Delete, 'forwarddelete': Key.Delete,
  'escape': Key.Escape, 'esc': Key.Escape,
  'left': Key.Left, 'right': Key.Right, 'up': Key.Up, 'down': Key.Down,
  'home': Key.Home, 'end': Key.End,
  'pageup': Key.PageUp, 'pagedown': Key.PageDown,
  'insert': Key.Insert,
  'capslock': Key.CapsLock,
  'numlock': Key.NumLock,
  'scrolllock': Key.ScrollLock,
  'pause': Key.Pause,
  // Media keys, by the names keys.ts accepts (this table is read without normalizing)
  'audioplay': Key.AudioPlay, 'playpause': Key.AudioPlay, 'play_pause': Key.AudioPlay, 'media_play_pause': Key.AudioPlay,
  'audionext': Key.AudioNext, 'nexttrack': Key.AudioNext, 'next_track': Key.AudioNext, 'medianext': Key.AudioNext,
  'audioprev': Key.AudioPrev, 'prevtrack': Key.AudioPrev, 'previoustrack': Key.AudioPrev, 'mediaprev': Key.AudioPrev,
  'audiomute': Key.AudioMute, 'mute': Key.AudioMute, 'volumemute': Key.AudioMute,
  'audiovolup': Key.AudioVolUp, 'volumeup': Key.AudioVolUp, 'volume_up': Key.AudioVolUp,
  'audiovoldown': Key.AudioVolDown, 'volumedown': Key.AudioVolDown, 'volume_down': Key.AudioVolDown,
  'print': Key.Print,
  'menu': Key.Menu,
  'f1': Key.F1, 'f2': Key.F2, 'f3': Key.F3, 'f4': Key.F4,
  'f5': Key.F5, 'f6': Key.F6, 'f7': Key.F7, 'f8': Key.F8,
  'f9': Key.F9, 'f10': Key.F10, 'f11': Key.F11, 'f12': Key.F12,
};

// Punctuation keys — nut-js enum names differ from the character.
const PUNCTUATION_KEYS: Record<string, Key> = {
  '-': Key.Minus,
  '=': Key.Equal,
  '[': Key.LeftBracket,
  ']': Key.RightBracket,
  '\\': Key.Backslash,
  ';': Key.Semicolon,
  "'": Key.Quote,
  ',': Key.Comma,
  '.': Key.Period,
  '/': Key.Slash,
  '`': Key.Grave,
};
