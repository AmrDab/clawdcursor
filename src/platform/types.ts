/**
 * PlatformAdapter — single contract for all platform-specific operations.
 *
 * Each platform implements this interface; business logic stays platform-free.
 */

export interface ScreenSize {
  /** Physical pixels (what screenshots are captured at). */
  physicalWidth: number;
  physicalHeight: number;
  /** Logical pixels (what mouse coordinates use). */
  logicalWidth: number;
  logicalHeight: number;
  /** Physical / logical (e.g. 2.0 on Retina, 1.0 on standard). */
  dpiRatio: number;
}

/**
 * A physical display. `getScreenSize()` returns the primary display only —
 * `listDisplays()` returns every connected display so callers can target a
 * specific one for screenshots or mouse coordinates.
 */
export interface Display {
  /** Index (0 = primary). Stable per boot. */
  index: number;
  /** Human label (e.g. "Display 1", "Built-in Retina Display"). */
  label: string;
  primary: boolean;
  /** Logical bounds — mouse-coordinate space. Can be negative for left-of-primary. */
  bounds: { x: number; y: number; width: number; height: number };
  /** Physical (pixel) dimensions. */
  physicalSize: { width: number; height: number };
  /** Physical / logical scale. */
  dpiRatio: number;
}

export interface ScreenshotResult {
  /** PNG image buffer. */
  buffer: Buffer;
  /** Image dimensions (may differ from screen size if resized). */
  width: number;
  height: number;
  /** Multiplier to convert image coords back to physical screen coords. */
  scaleFactor: number;
  /** Top-left of the captured area, in the same capture pixels as `screenshot`'s `region` (physical: on a macOS Retina
   *  screen these are not the logical points mouse coordinates use); absent = (0,0). */
  origin?: { x: number; y: number };
}

/** One window drawn by itself (PlatformAdapter.captureWindowOf). */
export interface WindowCapture {
  /** The window's own pixels, PNG: what covers it on screen is not in them. */
  png: Buffer;
  /** Where the window is, in screen coordinates (what `mouseClick` takes: points on macOS, physical pixels elsewhere). */
  bounds: { x: number; y: number; width: number; height: number };
  /** Image pixels per screen unit (the image may be at the window's own DPI, or a Retina backing scale). */
  pixelsPerUnit: number;
  title: string;
}

export interface WindowInfo {
  title: string;
  processName: string;
  /** The app's own display name when the OS reports one apart from the process name (Windows: the exe's file
   *  description, "Designcenter NX" for ugraf.exe). macOS already gives the localized name as `processName`. */
  appName?: string;
  processId: number;
  /** Native window class when the platform reports it (Windows) — e.g. tells a
   *  console window from a GUI window owned by a shell process. */
  className?: string;
  bounds: { x: number; y: number; width: number; height: number };
  isMinimized: boolean;
  /** Platform-opaque handle for re-targeting. */
  handle?: number | string;
  /** Windows, the window in front only: an owned window (a dialog, a message box): it belongs to another window of the app. */
  owned?: boolean;
  /**
   * Windows: the app a frame window hosts. A UWP app's top-level window belongs to ApplicationFrameHost; the app
   * itself owns the `Windows.UI.Core.CoreWindow` child. Reported by the launch's Win32 window read, so the app is
   * known by identity and not by its (localized) title.
   */
  hostedProcessId?: number;
  hostedProcessName?: string;
  /** The hosted app's own display name ("Calculator"). `appName` carries it once the window is resolved (frame-host.ts). */
  hostedAppName?: string;
  /** True when this is the adapter's best guess at the window in front (Linux without xdotool), not what the OS said. */
  guessed?: boolean;
  /**
   * Windows, the window in front only: a surface of the desktop shell, not an app's window: the taskbar, the desktop,
   * or a flyout of theirs (the tray overflow, Start, search, the notification centre). A flyout opens only on input
   * (ps-bridge.ps1 Test-ShellSurface).
   */
  shell?: boolean;
}

export interface UiElement {
  name: string;
  controlType: string;
  /** Platform subrole when present (macOS AX exposes e.g. "AXSecureTextField",
   *  "AXSearchField"); used to detect secureness and refine the role. */
  subrole?: string;
  /** Whether this is a password/secure field — its `value` is withheld. */
  secure?: boolean;
  bounds: { x: number; y: number; width: number; height: number };
  /** Optional structured value (e.g. text field contents). */
  value?: string;
  /** The focused-element read only: `value` was read from the element itself, so an empty one is an empty field. */
  readable?: boolean;
  /** The focused-element read only: a text area that holds a document's lines (macOS AXTextArea, shown as "Edit"). */
  multiline?: boolean;
  enabled?: boolean;
  /** Whether the element currently has keyboard focus. */
  focused?: boolean;
  /** Whether the element is currently selected (list items, tabs, radios). */
  selected?: boolean;
  /** Element is in a disabled (grayed-out) state. Opposite of `enabled`. */
  disabled?: boolean;
  /** Element is marked busy (e.g. progress in-flight). */
  busy?: boolean;
  offscreen?: boolean;
  /** Element supports expand/collapse (has an ExpandCollapse a11y pattern). */
  expandable?: boolean;
  /** Current expand state when `expandable` is true. */
  expanded?: boolean;
  /** Platform-opaque automation identifier (UIA AutomationId, AX identifier, AT-SPI name). */
  automationId?: string;
  /** Owning-process id when known. */
  processId?: number;
  /**
   * Human-readable description of the element when its primary `name` is
   * empty. UIA exposes this via `LocalizedControlType` / `HelpText`; AX
   * exposes it via `AXDescription` / `AXRoleDescription`; AT-SPI exposes
   * it via the `description` attribute. Many third-party macOS apps (Xcode
   * in particular) put their visible text in `AXDescription` rather than
   * `AXTitle`, so `name` arrives empty and the element looks anonymous to
   * the agent. Consumers should fall back through `name → description →
   * value → controlType` when rendering. Adapters populate when available;
   * undefined is acceptable (back-compat).
   */
  description?: string;
  /** What the app shows on hover, when the platform exposes it: UIA HelpText, AXHelp, the AT-SPI description. Set only when
   *  it differs from `name`; screen text, so quoted wherever it is shown (blind-hints.ts shownHelp). */
  help?: string;
  /** Checkbox / toggle state when the element supports toggling (UIA TogglePattern). */
  checked?: boolean | 'mixed';
  /**
   * Nesting depth in the tree getUiTree returned (0 = the window), when the
   * adapter knows it. Lets callers recover parent/child structure from the
   * flat list where geometry can't — e.g. scrolled-out elements with empty bounds.
   */
  depth?: number;
  /**
   * Inside an embedded document or web view (below a UIA Document, an AXWebArea, an AT-SPI document): its content, not the
   * app's own controls. read_tree lists the app's controls first (#383).
   */
  inDocument?: boolean;
}

export interface PermissionStatus {
  /** Can we send keyboard/mouse events to other apps? */
  input: boolean;
  /** Can we read window contents / accessibility tree? */
  accessibility: boolean;
  /** Can we capture the screen? */
  screenRecording: boolean;
}

export type MouseButton = 'left' | 'right' | 'middle';

/**
 * Result of the pre-click foreground promotion (Win32 WindowFromPoint +
 * SetForegroundWindow). `activated:false` means the OS refused to bring the
 * window at the click point to the foreground (foreground-lock) — the click
 * likely landed on a DIFFERENT window than intended, so the caller must warn
 * and not blindly send keystrokes next. `title`/`processName` identify the
 * window that was actually promoted/clicked.
 */
export interface FocusActivation {
  activated: boolean;
  title?: string;
  processName?: string;
  reason?: string;
  /** 'skipped-self-window' when the resolved window was a denylisted self/host
   *  window (agent hub, clawdcursor's own console) and was deliberately NOT
   *  raised — a stable code to branch on, vs. matching free-text `reason`. */
  action?: string;
}

/**
 * Windows and macOS native wheel APIs support both axes; Linux X11 uses xdotool
 * buttons 6/7 or nut-js's `scrollLeft/scrollRight`; Wayland is iffy on
 * horizontal and degrades gracefully.
 */
export type ScrollDirection = 'up' | 'down' | 'left' | 'right';

/**
 * Canonical window state verbs. `setWindowState('close')` is a polite
 * close request (WM_CLOSE / AXCloseAction / wmctrl -c) — the app MAY
 * prompt the user (e.g. "Save changes?") and refuse. Callers must not
 * assume the window was actually closed.
 */
export type WindowState = 'maximize' | 'minimize' | 'normal' | 'close';

/**
 * Invoke-element action union: the UIA ExpandCollapse / Toggle / Selection
 * patterns of `ps-bridge.ps1` on Windows, and the same actions in the macOS
 * bridges (ax-helper.swift, invoke-element.jxa) and the Linux AT-SPI bridge.
 */
export type InvokeAction =
  | 'click'
  | 'focus'
  | 'set-value'
  | 'get-value'
  | 'expand'
  | 'collapse'
  | 'toggle'
  | 'select';

/** Rung R1: input addressed to a window's control with no focus change and no cursor move (own-window plan). */
export interface DeliverTarget { processId?: number; handle?: number; /** the control's name: its text or its accessibility name */ name?: string }
export type DeliverInput = { text: string } | { setText: string } | { click: true };
export interface DeliverResult {
  success: boolean;
  method?: string;
  /** Read back from the control (text, setText). A click cannot be read back: false. */
  verified?: boolean;
  /** Why it was not delivered: uipi (elevated target), secure-field, user-foreground, use-cdp, no-window, no-control, ambiguous, bad-input, post-failed. */
  reason?: string;
  error?: string;
}

export interface WaitForElementQuery {
  name?: string;
  controlType?: string;
  processId?: number;
  /** Poll interval in ms (default 250). */
  intervalMs?: number;
}

/**
 * Platform-agnostic interface every supported OS implements.
 *
 * Business logic uses this interface and never touches `process.platform`.
 */
/** The window a user sees at a point. A Windows Store app's frame belongs to ApplicationFrameHost (`processId`); the app
 *  itself is `hostedProcessId`, as window lists report it (frame-host.ts). */
export interface WindowAtPoint { processId: number; title?: string; processName?: string; hostedProcessId?: number; hostedProcessName?: string }

export interface PlatformAdapter {
  /** OS family this adapter handles. */
  readonly platform: 'darwin' | 'win32' | 'linux';

  /** One-time setup (warm caches, start helpers). */
  init(): Promise<void>;

  // ─── PERMISSIONS ────────────────────────────────────────────────
  checkPermissions(): Promise<PermissionStatus>;

  // ─── DISPLAY ────────────────────────────────────────────────────
  /** Get the primary display geometry. */
  getScreenSize(): Promise<ScreenSize>;
  /** List ALL connected displays. Primary display is always at index 0. */
  listDisplays(): Promise<Display[]>;
  /**
   * Capture the full screen as PNG. Optionally resize to maxWidth.
   * `displayIndex` selects a specific display — 0 (default)
   * is primary. Passing an out-of-range index falls back to primary.
   * `region` captures that rectangle, in capture (physical) pixels — on macOS the Retina capture's pixels, not logical
   * points, as the caller (tools/desktop.ts) passes them.
   */
  screenshot(opts?: { maxWidth?: number; displayIndex?: number; region?: { x: number; y: number; width: number; height: number } }): Promise<ScreenshotResult>;

  // ─── WINDOWS ────────────────────────────────────────────────────
  listWindows(): Promise<WindowInfo[]>;
  getActiveWindow(): Promise<WindowInfo | null>;
  /** Optional, cheaper: who is in front (process, handle, class, caption, flags) with NO bounds or minimized state. For checks that only need identity. */
  getForegroundIdentity?(): Promise<WindowInfo | null>;
  /**
   * Optional: the window a user SEES at a point, in the space `mouseClick` takes (physical pixels on Windows, points on
   * macOS) — read-only, nothing is raised. Null = unknown or no window: callers treat it as allowed (fail open).
   */
  windowAtPoint?(x: number, y: number): Promise<WindowAtPoint | null>;
  /**
   * Optional: the largest visible, not minimized window of `pid`, drawn by itself — its own pixels even where other
   * windows cover it — with nothing raised or focused. Null: the pid has no such window. Throws why it could not be drawn
   * (not responding, Screen Recording refused). A platform without it cannot draw a covered window by itself.
   */
  captureWindowOf?(pid: number): Promise<WindowCapture | null>;
  /** `handle`: the exact window (Windows). When given, nothing else in the query is used. */
  focusWindow(query: { processName?: string; processId?: number; title?: string; handle?: number }): Promise<boolean>;
  /**
   * Why the last `focusWindow` returned false, when the platform knows more than "no match" (macOS: the focus went to another
   * app, which it names). Taken once: a second call is null.
   */
  takeFocusFailure?(): string | null;
  /**
   * What the last `focusWindow` / `setWindowState` acted on (a sentence naming the window; for a close, whether it is closed
   * or still open), or why it acted on nothing (no match, or the several that matched). Taken once: a second call is null.
   */
  takeWindowNote?(): string | null;

  /**
   * Canonical window-state control. Semantics:
   *   - 'maximize' — full-working-area size
   *   - 'minimize' — hide to taskbar/Dock
   *   - 'normal'   — restore from minimized/maximized to previous bounds
   *   - 'close'    — polite close request; app may prompt / refuse
   *
   * Target: the currently-focused window unless `query` is supplied.
   * Returns true when the request was accepted, NOT when the state
   * transition completed.
   */
  setWindowState(
    state: WindowState,
    query?: { processName?: string; processId?: number; title?: string },
  ): Promise<boolean>;

  /**
   * Set the foreground (or matched) window's logical-pixel bounds.
   * Returns true when the request was accepted. No-op where the WM
   * refuses programmatic move/resize (some tiling Linux WMs).
   */
  setWindowBounds(
    bounds: { x?: number; y?: number; width?: number; height?: number },
    query?: { processName?: string; processId?: number; title?: string },
  ): Promise<boolean>;

  // ─── ACCESSIBILITY ──────────────────────────────────────────────
  getUiTree(processId?: number): Promise<UiElement[]>;
  /**
   * `automationId` (optional) matches the element's platform identifier exactly —
   * UIA AutomationId, macOS AXIdentifier. Adapters without the concept ignore it.
   */
  findElements(query: { name?: string; controlType?: string; automationId?: string; processId?: number }): Promise<UiElement[]>;
  /** Optional: the window scope(s) the last findElements searched, in order,
   *  so a "(no elements found)" result can say where it looked. */
  lastFindScope?: Array<{ processId?: number; processName?: string; title?: string }> | null;
  /** Optional: why the last findElements / getUiTree came back short, so tools
   *  can say "timed out" / "partial" instead of a bare "(no elements found)" —
   *  an empty-looking blind read is exactly when agents abandon a11y. */
  lastFindError?: 'timeout' | 'error' | 'partial' | null;
  /** Optional: the wording for a `partial` find (macOS: not found in the readable part of the window, N elements did not answer). */
  lastFindNote?: string | null;
  lastTreeTruncated?: boolean;
  /**
   * Optional: set when the last `listWindows` came back incomplete — a ready-to-print one-line note naming the apps whose
   * windows are missing (the time budget ran out before they were read; on macOS, also windows on another Space, #278).
   * Null/absent: the list is complete.
   */
  lastWindowListPartial?: string | null;
  /**
   * Optional (macOS): the warning, if any, from the keystrokes sent since it was last taken — e.g. that a modal dialog of
   * another app had the keyboard, so the keys went there. Taking it clears it. Tools append it to what they report.
   */
  takeInputWarning?(): string | null;
  /**
   * Optional (Windows): what the platform did to run the acts since it was last taken, for the tool result: the rung used and
   * whether focus moved, or that it gave the user's window back. Taking it clears it; null when there is nothing to say.
   */
  takeRouteNote?(): string | null;
  /** Optional (Windows): add to what `takeRouteNote` says (the ladder, ladder.ts, names the rung it used). */
  noteRoute?(note: string): void;
  /**
   * Optional (Windows): rung R1. Deliver text (`text`: typed at the caret by window messages), a whole value (`setText`) or a
   * click to a native control of a window that is NOT in front, without taking the foreground or moving the cursor. Never to
   * the user's foreground window, never into a password field; a Chromium / Electron window is left to CDP; an elevated
   * target fails as `uipi`, never retried.
   */
  deliverToWindow?(target: DeliverTarget, input: DeliverInput): Promise<DeliverResult>;
  /** Optional (Windows): when the last input of any kind happened (`tick`, ours too) and how long ago (`idleMs`); null when unreadable. */
  userIdle?(): Promise<{ tick: number; idleMs: number } | null>;
  /** Optional (Windows): the real cursor's position, physical pixels. */
  cursorPos?(): Promise<{ x: number; y: number } | null>;
  /** Optional (Windows): put window `handle` back in front, verified (the foreground-lock workaround). */
  restoreForeground?(handle: number): Promise<boolean>;
  /**
   * Optional: false when typeText would expose the text outside this process — e.g. a typing helper that takes it as a
   * command-line argument, visible in the process list. Callers then paste (verified, clipboard restored) instead of
   * typing anything sensitive. Absent = private.
   */
  typingIsPrivate?(): boolean;
  /**
   * Optional (macOS): whether the clipboard holds something other than text (an image, a file) that saving its text and
   * writing it back would lose. False when it holds text only, or cannot be told.
   */
  clipboardHoldsNonText?(): Promise<boolean>;
  getFocusedElement(): Promise<UiElement | null>;
  /**
   * Optional: the whole text of the foreground window's document (a web page, an editor) read through accessibility
   * (Windows: UIA TextPattern) — no keystrokes, nothing selected, clipboard untouched. Null when it can't be read.
   */
  getPageText?(): Promise<{ text: string; name?: string } | null>;
  /**
   * Invoke an accessibility action on a named element. Platforms that
   * don't support a given action return `{ success:false }` — no throw.
   */
  invokeElement(query: {
    name?: string;
    controlType?: string;
    /** Exact platform identifier (macOS AXIdentifier); adapters without it ignore it. */
    automationId?: string;
    processId?: number;
    action?: InvokeAction;
    value?: string;
    /** Of several elements of that name, the one inside the window / dialog / pane whose name contains this (#382). */
    within?: string;
  }): Promise<{
    success: boolean;
    bounds?: { x: number; y: number; width: number; height: number };
    /** Action-specific payload, e.g. `{ value }` for get-value, `{ toggleState }` for toggle. On a by-name success, `target`:
     *  the element acted on and how its name matched (core/miss-text.ts targetOf). */
    data?: Record<string, unknown>;
  }>;

  /**
   * Optional: scroll an element that is inside its window but outside the visible part of it (below the fold of a web
   * page, past the end of a list) into view, using the platform's own call — UIA ScrollItemPattern.ScrollIntoView on
   * Windows, AXScrollToVisible on macOS, Component.scroll_to on Linux. Sends no input and never changes the foreground
   * window. The search is limited to the ACTIVE window (`windowHandle`, when known, must be it). `bounds` (screen space,
   * as last seen) picks the nearest of several elements that share a name; with several and no `bounds`, or a tie, the
   * platform REFUSES rather than pick one. On success `bounds` is where the element is NOW, and `name` / `role` are what
   * was scrolled, so the caller can check it is the element it meant. Absent: the platform cannot scroll an element
   * into view, and the caller says so instead of guessing.
   */
  scrollIntoView?(query: {
    name?: string;
    processId?: number;
    windowHandle?: number | string;
    bounds?: { x: number; y: number; width: number; height: number };
  }): Promise<{
    success: boolean;
    method?: string;
    bounds?: { x: number; y: number; width: number; height: number };
    /** The scrolled element's accessibility name and role, as the platform reports them. */
    name?: string;
    role?: string;
    error?: string;
  }>;

  /**
   * Poll for an element to appear. Returns the first matching element or
   * null when `timeoutMs` elapses. Useful for waiting out transient UI
   * (dialogs, spinners).
   */
  waitForElement(query: WaitForElementQuery, timeoutMs: number): Promise<UiElement | null>;

  // ─── INPUT (mouse) ──────────────────────────────────────────────
  /** Coords are in the OS mouse space: LOGICAL points on macOS, PHYSICAL pixels on Windows / Linux (coord-scale.ts).
   *  Returns a FocusActivation describing the window brought to the foreground
   *  at the click point (when the platform verifies it) so callers can WARN on
   *  a failed/ wrong-window activation; void/undefined when not verifiable. */
  mouseClick(x: number, y: number, opts?: { button?: MouseButton; count?: number }): Promise<FocusActivation | void>;
  mouseMove(x: number, y: number): Promise<void>;
  /**
   * Move relative to the current cursor position. On Wayland where
   * cursor-position queries are blocked, implementations SHOULD cache
   * the last target from `mouseMove`/`mouseClick` and offset from there;
   * if no cache is available, they return without error and log a
   * graceful-degradation warning.
   */
  mouseMoveRelative(dx: number, dy: number): Promise<void>;
  /**
   * Optional: move through every point in order in one call (Windows: one bridge round trip), `sleepMs` between points.
   * A press made before it stays down. Callers without it move point by point with `mouseMove`.
   */
  mouseMovePath?(points: Array<{ x: number; y: number }>, sleepMs?: number): Promise<void>;
  mouseDrag(x1: number, y1: number, x2: number, y2: number): Promise<void>;
  mouseScroll(x: number, y: number, direction: ScrollDirection, amount?: number): Promise<void>;

  /**
   * Press a button without releasing. Pairs with `mouseUp`. Enables:
   *   - Hold modifier + click (Ctrl+click, Shift+click selection)
   *   - Multi-point drags (mouseDown at A, mouseMove through path, mouseUp at B)
   *   - Press-and-hold gestures
   */
  mouseDown(button?: MouseButton): Promise<void>;
  /** Release a previously-pressed button. No-op if nothing pressed. */
  mouseUp(button?: MouseButton): Promise<void>;

  // ─── INPUT (keyboard) ───────────────────────────────────────────
  typeText(text: string): Promise<void>;
  keyPress(combo: PortableKeyCombo): Promise<void>;

  /**
   * Press a key without releasing. Pairs with `keyUp`. Enables:
   *   - Hold shift while clicking
   *   - Gaming-style chord input
   *   - OS shortcuts that require precise down/up timing
   *
   * `key` accepts the same tokens as `keyPress` (e.g. "shift", "Return",
   * "F5", "a"). macOS implementation uses `System Events` "key down"; Win
   * and Linux use nut-js `keyboard.pressKey`.
   */
  keyDown(key: PortableKeyCombo): Promise<void>;
  /** Release a previously-pressed key. No-op if not currently down. */
  keyUp(key: PortableKeyCombo): Promise<void>;

  // ─── CLIPBOARD ──────────────────────────────────────────────────
  readClipboard(): Promise<string>;
  writeClipboard(text: string): Promise<void>;

  // ─── APPS ───────────────────────────────────────────────────────
  launchApp(name: string, opts?: {
    /**
     * `name` is an app name an agent typed, not one from the alias table: start it only if it resolves to an APP the OS
     * knows (Windows: PATH / the Start menu; macOS: LaunchServices; Linux: PATH / a .desktop entry). Never hand it to a shell that could read it as a URI or a file, and never type it into a launcher search
     * (Start menu, Spotlight), which opens the best match for the text — possibly a document. Not found → `{}`.
     */
    nameOnly?: boolean;
    alwaysNewInstance?: boolean;
    url?: string;
    cwd?: string;
    /** Windows UWP AppsFolder ID. Ignored on macOS and Linux. */
    uwpAppId?: string;
    /**
     * Human-friendly term used when the platform falls back to its native
     * search launcher (Windows Start Menu, macOS Spotlight). When omitted,
     * the launcher uses `name` with the `.exe` / `.app` suffix stripped —
     * which works for most apps but fails for cases like `msedge.exe`
     * where the binary name isn't indexed (Windows Search would surface
     * Microsoft Store as the closest match instead of Microsoft Edge).
     * `APP_ALIASES` provides a curated `searchTerm` per app for this.
     */
    searchTerm?: string;
    /**
     * Skip the Start-Menu / search-launcher fallback (Windows). When the
     * direct launch doesn't surface a window, return `{}` instead of typing
     * the name into the OS search box. Used by `open_file` for a path, where
     * the fallback would type "explorer" and open File Explorer at **Home**
     * instead of the requested folder — a false "Opened" with a side effect.
     */
    noStartMenuFallback?: boolean;
    /**
     * The app's known process names (the alias row's `processNames`: Calculator → CalculatorApp, Outlook → olk).
     * A window is reported as the app's — already running, or just launched — only by identity (app-identity.ts):
     * its process is `name` or one of these. Never because its title contains the name.
     */
    processNames?: readonly string[];
    /**
     * `name` only starts something else (open_file: explorer.exe opens the file with its own program). The
     * launcher's windows are then never the result: only a window of `processNames` is, and with none given no
     * window is reported at all. Implies `noStartMenuFallback`.
     */
    viaLauncher?: boolean;
    /**
     * `pid` without `title`: the app's process is running but it has shown no window yet (a slow starter) — started,
     * not failed. `processName` is that process when the adapter knows it, so the caller can point to a later focus.
     * `alreadyRunning`: that process was there before this launch, which was handed to it — running, not started.
     * `startMenuAfter` (Windows): the Start-menu search fallback ran — keys were pressed and text typed on the user's
     * desktop — after this route showed no window.
     */
  }): Promise<{ pid?: number; title?: string; handle?: number | string; processName?: string; alreadyRunning?: boolean;
    startMenuAfter?: 'shell:AppsFolder' | 'Start-Process' }>;
}

/**
 * Portable key combo spec — uses semantic modifiers, not platform names.
 *
 * "mod" resolves to Cmd on macOS, Ctrl on Windows/Linux.
 * "alt" stays "alt" on Windows/Linux, becomes "option" on macOS at the OS level.
 *
 * Examples:
 *   "mod+s"       — save (Cmd+S on mac, Ctrl+S elsewhere)
 *   "mod+shift+t" — reopen tab
 *   "Return"      — single key
 *   "shift+Tab"   — modifier + key
 */
export type PortableKeyCombo = string;
