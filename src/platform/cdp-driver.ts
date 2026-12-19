/**
 * CDPDriver — Chrome DevTools Protocol driver for browser DOM interaction.
 *
 * This solves the "Gmail compose problem" and similar web-app challenges:
 * Windows UI Automation sees browser content as a monolithic "Document" or
 * "Pane" element — it can't reach individual DOM elements like input fields,
 * buttons, or content-editable divs inside web pages.
 *
 * CDPDriver connects to Chrome/Edge via the DevTools Protocol and provides:
 *   - DOM element queries by CSS selector, XPath, ARIA role, text content
 *   - Click, type, focus, select on DOM elements
 *   - Form filling by label text (finds the input associated with a label)
 *   - Page state queries (URL, title, ready state)
 *   - Script evaluation for custom interactions
 *
 * Connection:
 *   Edge/Chrome must be launched with --remote-debugging-port=9223
 *   Or connect to an existing Playwright-managed browser's CDP endpoint.
 *
 * Usage:
 *   const cdp = new CDPDriver();
 *   await cdp.connect();  // connects to Edge/Chrome on port 9223
 *
 *   // Click a button by text
 *   await cdp.clickByText('Compose');
 *
 *   // Type into a Gmail field
 *   await cdp.typeInField('[aria-label="To"]', 'user@example.com');
 *
 *   // Query elements
 *   const results = await cdp.querySelectorAll('button');
 */

import type { Browser, ElementHandle, Frame, Locator, Page } from 'playwright-core';   // the runtime import is lazy (connect): ~0.4 s off every server start
import { spawn } from 'child_process';
import * as os from 'os';
import * as path from 'path';
import * as fs from 'fs';
import { NAMED_AGENT_CDP_PORT } from './browser-config';
import { recordAgentBrowserOwner, closeOwnedAgentBrowser } from './agent-browser-life';
import { agentProfileDir, proveAgentBrowser, waitForAgentBrowser } from './agent-browser-proof';
import { fenceActive } from '../core/fence';
import { quoteScreenText } from '../core/untrusted-screen-content';
import { exactNamesOnly, noteInexact } from '../core/exact-names';
import { guardInputMethods } from './pointer-guard';

/**
 * The user's Downloads folder: ~/Downloads on every OS, or on Linux the folder user-dirs.dirs names (often localized), never
 * the home folder itself. What the agent's own browser downloads is kept there under its own name (owner, 2026-11-20:
 * Playwright puts downloads in a temp folder with random names and no extension, so a downloaded picture could not be used).
 */
export function downloadsDir(home: string = os.homedir(), platform: NodeJS.Platform = process.platform): string {
  if (platform === 'linux') {
    try {
      const m = /^XDG_DOWNLOAD_DIR="([^"]+)"/m.exec(fs.readFileSync(path.join(home, '.config', 'user-dirs.dirs'), 'utf8'));
      const dir = m ? m[1].replace(/^\$HOME/, home) : '';
      if (dir && path.resolve(dir) !== path.resolve(home)) return dir;
    } catch { /* not set: ~/Downloads */ }
  }
  return path.join(home, 'Downloads');
}

/**
 * Kept in Downloads: pictures, PDFs, text, audio and video, files that do not run when opened. Anything else (a program, a
 * script, an archive, a shortcut) stays where Playwright put it, with no name and no extension: a page cannot drop a
 * program into Downloads under a name of its choosing, which Chrome itself would have warned about.
 */
const KEPT_DOWNLOADS = new Set(['.jpg', '.jpeg', '.png', '.gif', '.webp', '.bmp', '.tif', '.tiff', '.heic', '.pdf', '.txt',
  '.csv', '.json', '.md', '.mp3', '.wav', '.m4a', '.mp4', '.webm', '.mov']);
export const keptDownload = (file: string): boolean => KEPT_DOWNLOADS.has(path.extname(file).toLowerCase());

/** Where a download goes in `dir`: the site's own file name, made safe, with " (1)", " (2)"… when that name is taken. */
export function freeDownloadPath(dir: string, suggested: string): string {
  let name = path.posix.basename(String(suggested ?? '').replace(/\\/g, '/'))
    .replace(/[\p{Cc}\p{Cf}]/gu, '')   // control, bidi and other format characters: no name shown back to front
    .replace(/[<>:"|?*]/g, '_')
    .replace(/[. ]+$/, '')             // Windows drops trailing dots and spaces: "x.exe." would become "x.exe"
    .trim();
  if (name.startsWith('.')) name = `_${name}`;   // never a hidden dotfile
  if (/^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(name)) name = `_${name}`;   // Windows device names
  if (!name) name = 'download';
  const ext = path.extname(name);
  const stem = name.slice(0, name.length - ext.length);
  for (let n = 0; ; n++) {
    const file = path.join(dir, n ? `${stem} (${n})${ext}` : name);
    if (!fs.existsSync(file)) return file;
  }
}

// ── Default CDP port — matches browser-config.ts and tool launch flags ──
const DEFAULT_CDP_PORT = 9223;
/** How long an attach-only connect waits for the user's browser to open its port: a host may start it seconds before (#378). */
const ATTACH_WAIT_MS = 10_000;
/** How long a browser this server just started has to come up. */
const LAUNCH_WAIT_MS = 12_000;
/** How long one iframe may take to answer a probe before it is skipped (#398). */
const CHILD_FRAME_MS = 1500;
/** How long a selector action waits for the page's own element before taking an iframe's match (#398). */
const MAIN_SETTLE_MS = 1000;
/** At most this many iframe controls in page_context, across all iframes (#398). */
const IFRAME_LINES = 60;
/** At most this many characters of one iframe's text in read_text (#398). */
const IFRAME_TEXT_CHARS = 1500;

/**
 * Page side of readText (runs in the browser, so it uses nothing outside itself). Of the elements a selector matches it reads
 * the first one that is rendered: a closed modal an app keeps in the DOM comes first in document order but is not on screen
 * (#512). If none is rendered it reads the first and says so. When innerText is empty (the page is still hydrating) it reads
 * a clone without script, style, noscript and template, whose textContent is code, not page text (#513). null: no match.
 */
export function pageReadText(args: { sel: string; max: number }): string | null {
  const all = Array.from(document.querySelectorAll(args.sel));
  if (!all.length) return null;
  const rendered = (e: Element) => e.getClientRects().length > 0 && getComputedStyle(e).visibility !== 'hidden';
  const hit = all.find(rendered);
  const el = hit ?? all[0];
  const noise = 'script,style,noscript,template';
  let raw = (el as HTMLElement).innerText || '';
  if (!raw && !el.matches(noise)) {
    const copy = el.cloneNode(true) as Element;
    copy.querySelectorAll(noise).forEach(n => n.remove());
    raw = copy.textContent || '';
  }
  const text = raw.replace(/\n{3,}/g, '\n\n').trim().substring(0, args.max);
  return hit || !text ? text : `[${all.length} match${all.length === 1 ? '' : 'es'}, none visible: the first, which is hidden]\n${text}`;
}

/** The origin a frame's content runs in: an about:blank / about:srcdoc frame (or one with no URL yet) takes its parent's. */
function frameOrigin(f: Frame): string {
  for (let x: Frame | null = f; x; x = x.parentFrame()) {
    const u = x.url();
    if (!u || /^about:/i.test(u)) continue;
    try { return new URL(u).origin; } catch { return 'null'; }
  }
  return 'null';
}

/** An iframe as a result names it: its origin, never its full URL (a query can carry a token); an opaque one by its scheme. */
function frameLabel(f: Frame): string {
  const o = frameOrigin(f);
  return o !== 'null' ? o : (/^[a-z][a-z0-9+.-]*:/i.exec(f.url())?.[0] ?? 'about:blank');
}

/** The iframe a caller named with `frame`: its URL holds that text (a URL or an origin). */
function named(f: Frame, frame: string): boolean {
  return f.url().includes(frame);
}

/** Wait until something answers on a CDP port, or `ms` pass: a browser takes seconds to open its port after it starts. */
async function waitForCdp(port: number, ms: number): Promise<void> {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    const up = await fetch(`http://127.0.0.1:${port}/json/version`, { signal: AbortSignal.timeout(1500) })
      .then(() => true, () => false);
    if (up) return;
    await new Promise(r => setTimeout(r, 400));
  }
}

/** Why attaching to `port` failed, from what (if anything) answers there (#378). */
async function whyNoCdp(port: number, err: unknown): Promise<string> {
  let info: { webSocketDebuggerUrl?: string } | null;
  try {
    const res = await fetch(`http://127.0.0.1:${port}/json/version`, { signal: AbortSignal.timeout(1500) });
    info = res.ok ? await res.json().catch(() => null) : null;
  } catch (e) {
    const code = (e as { cause?: { code?: string } }).cause?.code;
    return code === 'ECONNREFUSED'
      ? `nothing is listening on port ${port} (ECONNREFUSED)`
      : `port ${port} did not answer (${code ?? (e instanceof Error ? e.message : String(e))})`;
  }
  if (!info?.webSocketDebuggerUrl) {
    return `port ${port} answers, but not as a Chromium DevTools endpoint (another program, or a browser that is not Chrome/Edge/Chromium)`;
  }
  const msg = (err instanceof Error ? err.message : String(err)).split('\n')[0].slice(0, 200);
  return `the browser on port ${port} did not accept the attach: ${msg}`;
}

// ── Types ──

export interface DOMElementInfo {
  /** CSS selector that uniquely identifies this element */
  selector: string;
  /** Tag name (e.g. 'button', 'input', 'div') */
  tagName: string;
  /** Inner text content (truncated) */
  text: string;
  id: string;
  className: string;
  role: string;
  ariaLabel: string;
  /** Input type (for input elements) */
  type: string;
  placeholder: string;
  name: string;
  /** Bounding rect in viewport coordinates */
  bounds: { x: number; y: number; width: number; height: number };
  isVisible: boolean;
  isEnabled: boolean;
  /** A form control's current state (getInteractiveElements only). `value` is the page's text, already cut; `flag` is our own word. */
  state?: { value?: string; flag?: string; invalid?: string };
}

export interface CDPInteractionResult {
  success: boolean;
  method?: string;
  value?: string;
  error?: string;
  /** Title of the tab a navigate went to, read from that tab itself. */
  title?: string;
  /** Number of elements matched (for queries) */
  matchCount?: number;
  /** Reads the element the act went to, as it shows now (#399): what the caller checks the act against. */
  read?: () => Promise<FieldShown | null>;
  /** Origin of the iframe the element was found in; absent for the page itself (#398). */
  frame?: string;
  /** What a click by text hit, as the page names it (e.g. `<button> "Search"`), so the reply says which element took it. */
  clicked?: string;
}

/** Elements a type goes into: a text input, a textarea, or an editable element. A wrapper around one is not itself typeable. */
const EDITABLE = 'input:not([type=hidden]):not([type=checkbox]):not([type=radio]):not([type=button]):not([type=submit]):not([type=file]), textarea, [contenteditable]:not([contenteditable=false])';

/** The element a type should go to: `loc` when it is editable itself, else the editable inside it (a wrapper div), else null. */
async function editableOf(loc: Locator): Promise<Locator | null> {
  const own = await loc.evaluate((el: Element, sel: string) => el.matches(sel), EDITABLE, { timeout: 1000 }).catch(() => true);
  if (own) return loc;
  const inner = loc.locator(EDITABLE).first();
  return (await inner.count().catch(() => 0)) > 0 ? inner : null;
}

/** What a form element shows: `value` its text (a <select>: the chosen option's label, `option` its value). */
export interface FieldShown { value?: string; option?: string; readable?: boolean; secure?: boolean }

/**
 * Read a form element in the page: an input's / textarea's value, a <select>'s chosen option(s), an editable element's text.
 * A password input is withheld. Null when it cannot be read (gone, not a form element). Never throws.
 */
function readerOf(locator: Locator): () => Promise<FieldShown | null> {
  return () => locator.evaluate((el: any) => {
    if (el.type === 'password') return { secure: true };
    if (el.tagName === 'SELECT') {
      const o: any[] = Array.from(el.selectedOptions);
      return { value: o.map(x => x.label).join(', '), option: o.map(x => x.value).join(', '), readable: true };
    }
    if (typeof el.value === 'string') return { value: el.value, readable: true };
    return el.isContentEditable ? { value: String(el.innerText ?? ''), readable: true } : null;
  }, undefined, { timeout: 1000 }).catch(() => null);
}

/**
 * Launch flags for the agent's OWN dedicated browser (never the user's).
 * On Linux Chromium only builds its renderer accessibility tree for AT-SPI
 * when started with --force-renderer-accessibility; without it read_tree /
 * find / invoke saw no page content at all in the agent's browser. macOS is
 * the same in practice (#234): the page tree is built only once an AX client
 * asks, and read_tree / find saw only the window's toolbar and tab strip.
 * Windows is left on demand: Chromium turns its UIA tree on when a UIA client
 * asks for it, so every page doesn't pay for a tree nobody reads.
 * Port 0: the browser picks a free port and writes it into its profile, which is how it is later proved to be the
 * agent's own (agent-browser-proof.ts). A fixed port is passed only when whoever started the server named one.
 */
export function agentBrowserArgs(profileDir: string, platform: NodeJS.Platform = process.platform, port = 0): string[] {
  return [
    `--remote-debugging-port=${port}`,
    `--user-data-dir=${profileDir}`,
    '--no-first-run',
    '--no-default-browser-check',
    // A fresh --user-data-dir profile has no saved window bounds, so Chromium
    // opens at a small default size — the agent's browser came up as a tiny
    // window (session 2026-06-11). Start maximized so screenshots/coords have
    // the full viewport and the window is usable.
    '--start-maximized',
    ...(platform === 'linux' || platform === 'darwin' ? ['--force-renderer-accessibility'] : []),
    '--new-window',
    'about:blank',
  ];
}

/**
 * Seed the agent's OWN profile before launch (never the user's browser): Chrome
 * sign-in disallowed. On a fresh profile Chrome otherwise showed a focused
 * "Sign in to Chrome?" bubble — it could swallow the agent's keystrokes, and
 * "Continue as …" would sign the automation profile in to the user's Google
 * account (#236). Chrome recomputes `signin.allowed` from
 * `signin.allowed_on_next_startup` at every start, so both are written; with
 * sign-in disallowed Chrome turns off the web sign-in interception that shows
 * the bubble. Other prefs are kept; an unreadable file is left alone.
 */
export function seedAgentProfile(profileDir: string): void {
  const file = path.join(profileDir, 'Default', 'Preferences');
  let prefs: Record<string, any> = {};
  try {
    prefs = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (err) {
    // A fresh profile has no file yet; anything else is not ours to repair.
    if ((err as NodeJS.ErrnoException)?.code !== 'ENOENT') return;
  }
  if (!prefs || typeof prefs !== 'object' || Array.isArray(prefs)) return;
  prefs.signin = { ...(prefs.signin ?? {}), allowed: false, allowed_on_next_startup: false };
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(prefs));
  } catch { /* best-effort: the browser still launches */ }
}

/**
 * CDPDriver — interact with web page DOM elements via Chrome DevTools Protocol.
 *
 * Uses Playwright's CDP connection under the hood, so it works with any
 * Chromium-based browser launched with --remote-debugging-port. You can
 * also share a Page object directly.
 */
export class CDPDriver {
  private browser: Browser | null = null;
  private activePage: Page | null = null;
  private connected = false;
  private cdpPort: number;
  private ownsBrowser = false; // true if we created the browser connection
  private cursorInjected = false;
  // Provenance of the current connection, for honest disclosure to the agent:
  //  'dedicated' — we spawned a private --user-data-dir instance the agent owns.
  //  'attached'  — we connected to a browser ALREADY on the debug port, which
  //                may be the user's own session (navigation affects THEIR tabs).
  //  'unknown'   — not yet connected.
  private connectionMode: 'dedicated' | 'attached' | 'unknown' = 'unknown';
  // In 'attached' mode (someone else's browser), the agent must never drive the
  // user's existing tabs. The first navigate() opens the agent's OWN tab and all
  // subsequent work happens there. Mechanical — not dependent on the model
  // honoring the disclosure text (root-cause fix 2026-06-11).
  private agentTab: Page | null = null;

  /** How the live connection was established (see connectionMode). */
  getConnectionMode(): 'dedicated' | 'attached' | 'unknown' { return this.connectionMode; }

  private connectError = '';
  /** Downloads kept in the user's Downloads folder that no tool result has named yet (takeSavedDownloads). */
  private savedDownloads: string[] = [];
  private downloadPages = new WeakSet<Page>();
  private downloadsTo: () => string = () => downloadsDir();
  /** Why the last connect / ensureConnected failed, in words an agent can act on (#378); '' once connected. */
  getConnectError(): string { return this.connectError; }

  private pidCache: { browser: Browser; pid: number | null } | null = null;

  /**
   * OS process id of the connected browser (the process that owns its
   * windows), from CDP's SystemInfo.getProcessInfo; null when not connected or
   * the browser doesn't say. Lets the accessibility tools recognise the window
   * this driver can read over CDP (#235). Cached per connection.
   */
  async getBrowserPid(): Promise<number | null> {
    const browser = this.browser;
    if (!browser || !this.connected) return null;
    if (this.pidCache?.browser === browser) return this.pidCache.pid;
    let pid: number | null = null;
    try {
      const session = await browser.newBrowserCDPSession();
      try {
        const info = await session.send('SystemInfo.getProcessInfo') as { processInfo?: Array<{ type: string; id: number }> };
        const proc = info.processInfo?.find(p => p.type === 'browser');
        pid = typeof proc?.id === 'number' && proc.id > 0 ? proc.id : null;
      } finally {
        await session.detach().catch(() => { /* already gone */ });
      }
    } catch { /* older browser / not Chromium: unknown */ }
    this.pidCache = { browser, pid };
    return pid;
  }

  /**
   * @param cdpPort CDP debugging port (default 9223)
   */
  constructor(cdpPort = DEFAULT_CDP_PORT) {
    this.cdpPort = cdpPort;
    // Page actions: refused once the user stops clawdcursor, and recorded as acts in the browser's process (pointer-guard.ts).
    guardInputMethods(this, () => this.getBrowserPid());
  }

  // ════════════════════════════════════════════════════════════════════
  // CONNECTION
  // ════════════════════════════════════════════════════════════════════

  /**
   * Connect to an existing Chrome/Edge instance via CDP.
   *
   * The browser must be launched with:
   *   msedge.exe --remote-debugging-port=9223
   *   chrome.exe --remote-debugging-port=9223
   *
   * @param port Override the port for this attempt (defaults to the
   *   constructor port). A port is a browser someone else put on the wire →
   *   'attached'. A port number never makes a browser the agent's own: that is
   *   connectOwn's proof. The one exception is the port whoever started the
   *   server named as the agent's (CLAWD_AGENT_CDP_PORT) → 'dedicated'.
   * @param opts.quiet Do not log a failed attempt (a probe made on every browser read).
   * @param opts.timeoutMs How long to wait for the browser to answer (default 15 s).
   * @returns true if connected successfully
   */
  async connect(port?: number, opts: { quiet?: boolean; timeoutMs?: number } = {}): Promise<boolean> {
    const targetPort = port ?? this.cdpPort;
    const named = targetPort === NAMED_AGENT_CDP_PORT;
    // The test fence (core/fence.ts): only the agent's own browser, never one the user put on the wire.
    if (fenceActive() && !named) {
      this.connectError = `port ${targetPort} is closed to clawdcursor by the test fence (only the agent's own browser may be driven)`;
      return false;
    }
    return this.open(`http://127.0.0.1:${targetPort}`, targetPort, named ? 'dedicated' : 'attached', opts);
  }

  /**
   * Connect to the agent's OWN browser, if one is running: the browser on the agent's profile, proved by what that
   * browser wrote there (agent-browser-proof.ts), on whatever port it picked. Nothing else is attached to, whatever
   * port it listens on. With a port named by whoever started the server, that port is the agent's browser instead.
   */
  async connectOwn(opts: { quiet?: boolean; timeoutMs?: number } = {}): Promise<boolean> {
    if (NAMED_AGENT_CDP_PORT !== undefined) return this.connect(NAMED_AGENT_CDP_PORT, opts);
    const own = await proveAgentBrowser();
    if (!own) {
      this.connectError = "the agent's own browser is not running";
      return false;
    }
    return this.open(own.wsUrl, own.port, 'dedicated', opts);
  }

  /** Attach over CDP to `endpoint` (an http address, or the browser's own socket) and pick the page to work in. */
  private async open(endpoint: string, targetPort: number, mode: 'dedicated' | 'attached', opts: { quiet?: boolean; timeoutMs?: number }): Promise<boolean> {
    try {
      const { chromium } = await import('playwright-core');
      this.browser = await chromium.connectOverCDP(
        endpoint,
        { timeout: opts.timeoutMs ?? 15000 },
      );
      this.ownsBrowser = true;
      this.connectionMode = mode;
      this.agentTab = null;   // fresh connection → no agent tab claimed yet

      // Get the most relevant tab — search ALL browser contexts (not just the first)
      // Priority: user-navigated pages > pinned/system widgets > browser internal pages
      const BLOCKED_URL_PATTERNS = [
        'edge://', 'chrome://', 'about:',
        // Known OEM/vendor widget pages that embed browsers as system components
        'vantage.csw.lenovo.com', 'lenovo.com/widget',
        'msn.com/spartan', 'bing.com/widget',
        'ntp.msn.com',
      ];
      const isUserPage = (url: string) =>
        url.startsWith('http') &&
        !BLOCKED_URL_PATTERNS.some(blocked => url.includes(blocked));

      const contexts = this.browser.contexts();
      // The agent's own browser only (not one of the user's): every page's downloads, those opened later included, are
      // kept in the user's Downloads folder (keepDownloads).
      if (this.connectionMode === 'dedicated') for (const c of contexts) {
        try {
          c.pages().forEach(p => this.keepDownloads(p));
          c.on('page', p => this.keepDownloads(p));
        } catch { /* a convenience: it never fails a connect */ }
      }
      const allPages: Page[] = contexts.flatMap(ctx => ctx.pages());
      const userPages = allPages.filter(p => isUserPage(p.url()));
      // Extension/devtools pages (e.g. a wallet's background UI) are never the
      // page the agent means — prefer anything else before falling back to them.
      const INTERNAL = ['edge://', 'chrome://', 'about:', 'chrome-extension://', 'extension://', 'devtools://'];
      const fallbackPage = allPages.find(p => !INTERNAL.some(s => p.url().startsWith(s)))
        ?? allPages.find(p => p.url().startsWith('about:'))
        ?? allPages[0] ?? null;

      // Among user pages, prefer the last one (most recently opened/navigated)
      this.activePage = userPages.length > 0
        ? userPages[userPages.length - 1]
        : fallbackPage;

      if (!this.activePage) {
        console.warn('   ⚠️ CDPDriver: connected but no pages found');
        this.connectError = `the browser on port ${targetPort} has no open page`;
        return false;
      }

      this.connected = true;
      this.connectError = '';
      const title = await this.activePage.title().catch(() => '(unknown)');
      console.log(`   🔌 CDPDriver: connected to "${title}" at ${this.activePage.url()}`);
      return true;
    } catch (err) {
      if (!opts.quiet) console.log(`   ❌ CDPDriver: failed to connect to CDP port ${targetPort}: ${err}`);
      this.connectError = await whyNoCdp(targetPort, err);
      return false;
    }
  }

  /** A finished download of this page, of a kept type, is copied to the user's Downloads folder under its own name. */
  private keepDownloads(page: Page): void {
    if (this.downloadPages.has(page)) return;
    this.downloadPages.add(page);
    page.on('download', download => {
      void (async () => {
        const dir = this.downloadsTo();
        fs.mkdirSync(dir, { recursive: true });
        const file = freeDownloadPath(dir, download.suggestedFilename());
        if (!keptDownload(file)) return;
        await download.saveAs(file);   // waits for it to finish
        this.savedDownloads.push(file);
      })().catch(() => { /* cancelled or failed: nothing kept */ });
    });
  }

  /** The downloads kept since the last time this was asked, for the next tool result to name; emptied. */
  takeSavedDownloads(): string[] {
    return this.savedDownloads.splice(0);
  }

  /** For test code only: where downloads are kept. */
  __setDownloadsDirForTests(dir: string): void { this.downloadsTo = () => dir; }

  /**
   * Ensure a CDP connection exists WITHOUT disturbing the user's own browser.
   *
   * The agent's own browser and the user's are told apart by proof, never by
   * a port number (the agent's browser is used only when clawdcursor can prove
   * it is its own):
   *
   *   1. Already connected → done.
   *   2. Attach to our own dedicated instance (connectOwn): the browser running
   *      on the agent's profile, proved by what it wrote there → 'dedicated'.
   *   3. Attach on the user port (constructor port, default 9223) — a browser
   *      the USER put on the wire (their own flags, relaunch_with_cdp, the
   *      relay) → 'attached'; navigation gets new-tab discipline.
   *   4. If `launch` is allowed, spawn the SYSTEM browser with a dedicated
   *      `--user-data-dir`, on a free port it picks itself, and attach once it
   *      is proved. Chromium keys its single-instance
   *      lock on the profile directory, so this starts a SEPARATE process that
   *      never closes or reuses the user's windows. The blank tab is labeled
   *      "ClawdCursor — agent browser" so the window is recognizable and
   *      doesn't get silently adopted as a personal browser.
   *
   * Connecting stays quiet: nothing is raised here. navigate() is what brings
   * the browser window to the front (#277).
   *
   * @param opts.launch   Allow launching a dedicated instance (default false → attach-only).
   * @param opts.exePaths Candidate browser executables, in priority order.
   */
  async ensureConnected(opts: { launch?: boolean; exePaths?: string[] } = {}): Promise<boolean> {
    if (await this.isConnected()) return true;
    // 2. Our own dedicated instance from a previous run, if it's still alive.
    if (await this.connectOwn()) return true;                  // → 'dedicated'
    // 3. A browser the user put on the debug port. Attach-only has nothing to fall back to, and the host may have
    //    started that browser seconds ago: give its port a bounded wait before giving up (#378).
    const fenced = fenceActive();
    if (!opts.launch && !fenced) await waitForCdp(this.cdpPort, ATTACH_WAIT_MS);
    if (await this.connect(this.cdpPort)) return true;         // → 'attached'
    if (!opts.launch || fenced) return false;   // fenced: launch nothing

    const exe = (opts.exePaths ?? []).find(p => {
      try { return fs.existsSync(p); } catch { return false; }
    });
    if (!exe) {
      console.log('   ❌ CDPDriver: no browser executable found to launch with CDP');
      this.connectError = 'no browser on the debug port, and no Chrome or Edge executable was found to launch';
      return false;
    }

    // Dedicated profile dir → a separate Chromium instance that won't touch
    // the user's running browser.
    const profileDir = agentProfileDir();
    try { fs.mkdirSync(profileDir, { recursive: true }); } catch { /* best-effort */ }
    seedAgentProfile(profileDir);

    let browserPid: number | undefined;
    const started = Date.now();
    try {
      const child = spawn(exe, agentBrowserArgs(profileDir, process.platform, NAMED_AGENT_CDP_PORT ?? 0), { stdio: 'ignore', detached: true });
      child.unref();
      browserPid = child.pid;
    } catch (err) {
      console.log(`   ❌ CDPDriver: failed to spawn browser with CDP: ${err}`);
      this.connectError = `could not start ${exe}: ${err}`;
      return false;
    }

    // This server launched it: it closes it when the session ends. The record names the port the browser really took.
    if (NAMED_AGENT_CDP_PORT !== undefined) {
      recordAgentBrowserOwner(NAMED_AGENT_CDP_PORT, browserPid, started);
      await waitForCdp(NAMED_AGENT_CDP_PORT, LAUNCH_WAIT_MS);
    } else {
      const own = await waitForAgentBrowser(LAUNCH_WAIT_MS, profileDir);
      recordAgentBrowserOwner(own?.port ?? 0, browserPid, started);
      if (!own) {
        console.log('   ❌ CDPDriver: the agent browser was started but did not come up as the agent\'s own');
        this.connectError = `the agent browser was started, but within ${LAUNCH_WAIT_MS / 1000} s no browser running on its profile (${profileDir}) answered as its own. If an agent browser window from an earlier session is still open, close it and connect again`;
        return false;
      }
    }
    // We spawned a dedicated --user-data-dir instance, and it proved itself: the agent owns it.
    const ok = await this.connectOwn();
    if (ok) await this.labelAgentBrowser();
    return ok;
  }

  /**
   * Stamp the dedicated instance's blank tab so the WINDOW is identifiable in
   * the taskbar / Alt-Tab as the agent's, not a second personal browser. The
   * 2026-06-11 incident started exactly this way: an unlabeled agent instance
   * lingered, the user adopted it for music, and a later attach drove their tab.
   */
  private async labelAgentBrowser(): Promise<void> {
    try {
      const pg = this.activePage;
      if (!pg || !pg.url().startsWith('about:')) return;
      await pg.evaluate(() => {
        document.title = 'ClawdCursor — agent browser';
        document.body.innerHTML =
          '<div style="font-family:system-ui;padding:40px;color:#444">' +
          '<h2 style="margin:0 0 8px">🐾 ClawdCursor — agent browser</h2>' +
          '<p>This window belongs to the clawdcursor agent (dedicated profile, port-isolated from your own browser).<br>' +
          'You can minimize it; closing it just makes the agent launch a fresh one next time.</p></div>';
      });
    } catch { /* cosmetic only — never fail the connection over it */ }
  }

  /**
   * Navigate the active page to a URL (waits for DOM content to load), then
   * raise the browser so the person at the screen sees what the agent drives.
   */
  async navigate(url: string): Promise<CDPInteractionResult> {
    // ATTACHED mode = someone else's browser (likely the user's session). The
    // agent must not commandeer whatever tab the user last touched — claim ONE
    // tab of our own on first navigation and stay in it. Mechanical, so it
    // holds even when the model ignores the disclosure text.
    if (this.connectionMode === 'attached' && this.browser) {
      try {
        if (!this.agentTab || this.agentTab.isClosed()) {
          const ctx = this.browser.contexts()[0];
          this.agentTab = await ctx.newPage();
          console.log('   🗂 CDPDriver: attached mode — opened a dedicated agent tab (user tabs untouched)');
        }
        this.activePage = this.agentTab;
      } catch { /* tab creation failed — fall back to the current page */ }
    }
    const pg = this.requirePage();
    try {
      await pg.goto(url, { waitUntil: 'domcontentloaded', timeout: 20_000 });
      // A single-page app renders after DOMContentLoaded, so the next find or
      // click missed. Wait for the network to go quiet (500 ms with no requests),
      // for 3 s at most; a page that never settles must not fail the navigate.
      try { await pg.waitForLoadState('networkidle', { timeout: 3_000 }); } catch { /* cap reached: carry on */ }
      await this.raiseWindow(pg);
      // Title and URL come from the tab just navigated, not from whichever page was active before.
      const title = await pg.title().catch(() => undefined);
      return { success: true, method: 'goto', value: pg.url(), title };
    } catch (err) {
      return { success: false, error: err instanceof Error ? err.message : String(err) };
    }
  }

  /**
   * Bring the page's tab, then its OS window, to the front (#277): CDP works
   * whatever the z-order, so the browser otherwise stayed hidden behind other
   * apps. Page.bringToFront only selects the tab; the window is raised through
   * the platform adapter by the connected browser's pid, since the user's own
   * Chrome and the agent's can run side by side. Never throws: a failed raise
   * must not fail the navigation. Skipped after the user's Stop, or unless they have been quiet for 3 s, as for any window raise.
   */
  private async raiseWindow(pg: Page): Promise<void> {
    try {
      // A pause that came up while the page loaded has the user's keyboard (its reply box): never raise over it.
      const [{ pauseGate }, { foreignOverlayState }] = await Promise.all([import('../core/pause-gate'), import('../core/overlay-state')]);
      if (pauseGate.current() || foreignOverlayState().paused) return;
      const { isStopped, userQuietForFront } = await import('../core/control');
      if (isStopped() || !(await userQuietForFront())) {
        console.warn('   ⚠️ CDPDriver: not raising the browser window (the user pressed Stop or is using the keyboard or mouse)');
        return;
      }
      await pg.bringToFront();
      const pid = await this.getBrowserPid();
      if (pid === null) return;
      const { getPlatform } = await import('./index');
      if (!(await (await getPlatform()).focusWindow({ processId: pid }))) {
        console.warn(`   ⚠️ CDPDriver: could not raise the browser window (pid ${pid})`);
      }
    } catch (err) {
      console.warn(`   ⚠️ CDPDriver: could not raise the browser window: ${err}`);
    }
  }

  /**
   * Attach to an existing Playwright Page object.
   * Use this when an outer caller already holds a CDP connection — avoid duplicate CDP connections.
   */
  attachToPage(page: Page): void {
    this.activePage = page;
    this.connected = true;
    this.ownsBrowser = false;
    // An externally supplied page is by definition not our dedicated instance.
    this.connectionMode = 'attached';
    console.log(`   🔌 CDPDriver: attached to existing page`);
  }

  /**
   * A browser read's way in when nothing is attached: one quiet attempt on the agent's OWN browser, proved as its own (the
   * startup connect tries the user's port, so the agent's browser, already up, stays unattached until now). Never the user's
   * port, never another program's and never a launch, which is why attaching without being asked is safe. A local browser
   * answers in milliseconds: the short wait keeps a slow endpoint from stalling every read for connect's full 15 s.
   */
  async attachOwn(): Promise<boolean> {
    if (await this.isConnected()) return true;
    return this.connectOwn({ quiet: true, timeoutMs: 3_000 });
  }

  /** Check if we're connected and the page is still alive */
  async isConnected(): Promise<boolean> {
    if (!this.connected || !this.activePage) return false;
    try {
      await this.activePage.title();
      return true;
    } catch {
      this.connected = false;
      return false;
    }
  }

  /** Tabs of the CONNECTED browser (whichever port/instance that is), active one flagged. */
  async listTabs(): Promise<Array<{ url: string; title: string; active: boolean }>> {
    if (!this.browser) return [];
    const tabs: Array<{ url: string; title: string; active: boolean }> = [];
    for (const context of this.browser.contexts()) {
      for (const page of context.pages()) {
        const title = await page.title().catch(() => '(unknown)');
        tabs.push({ url: page.url(), title, active: page === this.activePage });
      }
    }
    return tabs;
  }

  /**
   * Switch to a different tab by URL substring or title substring.
   */
  async switchTab(urlOrTitleSubstring: string): Promise<boolean> {
    if (!this.browser) return false;

    const lower = urlOrTitleSubstring.toLowerCase();

    for (const context of this.browser.contexts()) {
      for (const page of context.pages()) {
        try {
          const url = page.url().toLowerCase();
          const title = (await page.title()).toLowerCase();
          if (url.includes(lower) || title.includes(lower)) {
            this.activePage = page;
            this.cursorInjected = false; // Reset — new page doesn't have our overlay
            await page.bringToFront();
            console.log(`   🔌 CDPDriver: switched to tab "${await page.title()}"`);
            return true;
          }
        } catch (err) {
          console.debug(`[CDPDriver] Tab switch attempt failed: ${err}`);
          continue;
        }
      }
    }

    return false;
  }

  // ════════════════════════════════════════════════════════════════════
  // ELEMENT QUERIES
  // ════════════════════════════════════════════════════════════════════

  async querySelectorAll(selector: string, maxResults = 20): Promise<DOMElementInfo[]> {
    const pg = this.requirePage();

    return pg.evaluate(
      (args: { sel: string; max: number }) => {
        const elements = document.querySelectorAll(args.sel);
        const infos: any[] = [];

        for (let i = 0; i < Math.min(elements.length, args.max); i++) {
          const el = elements[i] as HTMLElement;
          const rect = el.getBoundingClientRect();

          // Generate a unique CSS selector inside evaluate where we have DOM access
          let selector: string;
          if (el.id) {
            selector = `#${el.id}`;
          } else {
            const testId = el.getAttribute('data-testid');
            if (testId) {
              selector = `[data-testid="${testId}"]`;
            } else {
              const parent = el.parentElement;
              if (parent) {
                let typeIndex = 0;
                for (const sibling of parent.children) {
                  if (sibling.tagName === el.tagName) {
                    typeIndex++;
                    if (sibling === el) break;
                  }
                }
                selector = `${el.tagName.toLowerCase()}:nth-of-type(${typeIndex})`;
              } else {
                selector = el.tagName.toLowerCase();
              }
            }
          }

          infos.push({
            selector,
            tagName: el.tagName.toLowerCase(),
            text: (el.textContent || '').trim().substring(0, 100),
            id: el.id || '',
            className: typeof el.className === 'string' ? el.className : '',
            role: el.getAttribute('role') || '',
            ariaLabel: el.getAttribute('aria-label') || '',
            type: (el as HTMLInputElement).type || '',
            placeholder: (el as HTMLInputElement).placeholder || '',
            name: el.getAttribute('name') || '',
            bounds: {
              x: Math.round(rect.x),
              y: Math.round(rect.y),
              width: Math.round(rect.width),
              height: Math.round(rect.height),
            },
            isVisible: rect.width > 0 && rect.height > 0 && getComputedStyle(el).visibility !== 'hidden',
            isEnabled: !(el as HTMLInputElement).disabled,
          });
        }

        return infos;
      },
      { sel: selector, max: maxResults },
    );
  }

  async querySelector(selector: string): Promise<DOMElementInfo | null> {
    const results = await this.querySelectorAll(selector, 1);
    return results.length > 0 ? results[0] : null;
  }

  /**
   * Find form fields by their associated label text.
   * Handles both <label for="..."> and label wrapping the input.
   */
  async findFieldByLabel(labelText: string, frame: Frame = this.requirePage().mainFrame()): Promise<DOMElementInfo | null> {
    const result: DOMElementInfo | null = await frame.evaluate(
      (searchLabel: string) => {
        const lower = searchLabel.toLowerCase();

        // Strategy 1: <label for="inputId">Label Text</label>
        const labels = document.querySelectorAll('label');
        for (const label of labels) {
          if ((label.textContent || '').trim().toLowerCase().includes(lower)) {
            const forId = label.getAttribute('for');
            if (forId) {
              const input = document.getElementById(forId);
              if (input) {
                const rect = input.getBoundingClientRect();
                return {
                  selector: `#${input.id}`,
                  tagName: input.tagName.toLowerCase(),
                  text: '',
                  id: input.id || '',
                  className: typeof input.className === 'string' ? input.className : '',
                  role: input.getAttribute('role') || '',
                  ariaLabel: input.getAttribute('aria-label') || '',
                  type: (input as HTMLInputElement).type || '',
                  placeholder: (input as HTMLInputElement).placeholder || '',
                  name: input.getAttribute('name') || '',
                  bounds: { x: Math.round(rect.x), y: Math.round(rect.y), width: Math.round(rect.width), height: Math.round(rect.height) },
                  isVisible: rect.width > 0 && rect.height > 0,
                  isEnabled: !(input as HTMLInputElement).disabled,
                };
              }
            }
            // Strategy 2: label wraps input
            const input = label.querySelector('input, textarea, select');
            if (input) {
              const htmlInput = input as HTMLElement;
              const rect = input.getBoundingClientRect();
              return {
                selector: htmlInput.id ? `#${htmlInput.id}` : '',
                tagName: input.tagName.toLowerCase(),
                text: '',
                id: htmlInput.id || '',
                className: typeof htmlInput.className === 'string' ? htmlInput.className : '',
                role: input.getAttribute('role') || '',
                ariaLabel: input.getAttribute('aria-label') || '',
                type: (input as HTMLInputElement).type || '',
                placeholder: (input as HTMLInputElement).placeholder || '',
                name: input.getAttribute('name') || '',
                bounds: { x: Math.round(rect.x), y: Math.round(rect.y), width: Math.round(rect.width), height: Math.round(rect.height) },
                isVisible: rect.width > 0 && rect.height > 0,
                isEnabled: !(input as HTMLInputElement).disabled,
              };
            }
          }
        }

        // Strategy 3: aria-label match on input/textarea
        const inputs = document.querySelectorAll('input, textarea, select, [contenteditable="true"]');
        for (const input of inputs) {
          const ariaLabel = (input.getAttribute('aria-label') || '').toLowerCase();
          const placeholder = ((input as HTMLInputElement).placeholder || '').toLowerCase();
          const name = (input.getAttribute('name') || '').toLowerCase();

          if (ariaLabel.includes(lower) || placeholder.includes(lower) || name.includes(lower)) {
            const htmlInput = input as HTMLElement;
            const rect = input.getBoundingClientRect();
            if (rect.width > 0 && rect.height > 0) {
              return {
                selector: htmlInput.id ? `#${htmlInput.id}` : '',
                tagName: input.tagName.toLowerCase(),
                text: '',
                id: htmlInput.id || '',
                className: typeof htmlInput.className === 'string' ? htmlInput.className : '',
                role: input.getAttribute('role') || '',
                ariaLabel: input.getAttribute('aria-label') || '',
                type: (input as HTMLInputElement).type || '',
                placeholder: (input as HTMLInputElement).placeholder || '',
                name: input.getAttribute('name') || '',
                bounds: { x: Math.round(rect.x), y: Math.round(rect.y), width: Math.round(rect.width), height: Math.round(rect.height) },
                isVisible: true,
                isEnabled: !(input as HTMLInputElement).disabled,
              };
            }
          }
        }

        return null;
      },
      labelText,
    );

    return result;
  }

  // ════════════════════════════════════════════════════════════════════
  // ELEMENT INTERACTION
  // ════════════════════════════════════════════════════════════════════

  /**
   * Click an element by CSS selector.
   * Uses JS dispatchEvent (reliable on background CDP tabs with 0x0 viewport).
   * Falls back to Playwright click if JS dispatch doesn't work.
   */
  async click(selector: string, inFrame?: string): Promise<CDPInteractionResult> {
    this.requirePage();
    try {
      const w = await this.frameWith(selector, inFrame);
      if ('fail' in w) return w.fail;
      const f = w.f;
      const frame = this.frameUrl(f);
      // Primary: JS-based click (works on background tabs)
      const clicked = await f.evaluate((sel: string) => {
        const el = document.querySelector(sel) as HTMLElement;
        if (!el) return false;
        el.click();
        return true;
      }, selector);
      if (clicked) return { success: true, method: 'js.click', frame };
      await this.moveCursorToSelector(selector, f);
      await f.click(selector, { timeout: 5000, force: true });
      return { success: true, method: 'playwright.click', frame };
    } catch (err) {
      return {
        success: false,
        error: `Click failed on "${selector}": ${err instanceof Error ? err.message : String(err)}`,
      };
    }
  }

  /**
   * Click an element by its visible text content. A visible, enabled control whose text or label IS `text` wins; then one
   * that starts with it; then one that holds it. Several of the last two kinds are refused with a short list, since the
   * first of them is a guess. The reply says which element took the click. As a step of a batch (core/exact-names.ts) only
   * the first kind is clicked: one that starts with or holds the text is listed, not clicked.
   */
  async clickByText(text: string, deadline = Infinity, inFrame?: string): Promise<CDPInteractionResult> {
    this.requirePage();
    try {
      // Per frame, both passes (named controls, then locators) before the next frame: a match on the page always wins over
      // an iframe's. `deadline` stops the iframe walk and caps the locator click (#101).
      const exactOnly = exactNamesOnly();
      const found = await this.inFrames(async (f): Promise<{ el?: ElementHandle; loc?: Locator; ambiguous?: string[] } | null> => {
        const byControl = await this.controlByText(f, text, exactOnly);
        if (byControl) return byControl;
        return this.locatorByText(f, text, exactOnly);
      }, { deadline, frame: inFrame });
      if (!found) return { success: false, error: `no element found with text "${text}" in ${await this.searched(inFrame)}` };
      if ('foreign' in found) return this.foreign(found.foreign);
      const frame = this.frameUrl(found.frame);
      if (found.hit.ambiguous && exactOnly) {
        noteInexact(text, found.hit.ambiguous);
        return { success: false, error: `no element has exactly the text "${text}", nothing was clicked; the closest: ${found.hit.ambiguous.join(', ')}. Give its full text, or click it by its selector (cdp_page_context lists them)` };
      }
      if (found.hit.ambiguous) {
        return { success: false, error: `"${text}" matches several elements and none exactly: ${found.hit.ambiguous.join(', ')}. Click one by its selector (cdp_page_context lists them), or give its full text` };
      }
      if (found.hit.el) {
        // A JS click works on background tabs
        const clicked = await found.hit.el.evaluate((el: Element) => {
          (el as HTMLElement).click();
          const label = ((el.textContent || '').trim() || el.getAttribute('aria-label') || '').replace(/\s+/g, ' ').slice(0, 60);
          return `<${el.tagName.toLowerCase()}> "${label}"`;
        });
        return { success: true, method: 'js.clickByText', frame, clicked: typeof clicked === 'string' ? clicked : undefined };
      }
      const loc = found.hit.loc!;
      const clicked = await loc.evaluate((el: Element) => `<${el.tagName.toLowerCase()}> "${(el.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 60)}"`, undefined, { timeout: 1000 }).catch(() => undefined);
      await loc.click({ timeout: Math.max(1, Math.min(3000, deadline - Date.now())), force: true });
      return { success: true, method: 'playwright.getByText', frame, clicked: typeof clicked === 'string' ? clicked : undefined };
    } catch (err) {
      return {
        success: false,
        error: `clickByText("${text}") failed: ${err instanceof Error ? err.message : String(err)}`,
      };
    }
  }

  /**
   * clickByText's first pass in one frame: among the visible, enabled buttons, links, menu items and tabs, the one whose text
   * or aria-label is `text`, else starts with it, else holds it (case and spacing aside). A tie in the first tier takes the
   * first; a tie in the others is returned as a list of names, not a pick.
   */
  private async controlByText(f: Frame, text: string, exactOnly = false): Promise<{ el?: ElementHandle; ambiguous?: string[] } | null> {
    const h = await f.evaluateHandle((arg: string | { searchText: string; exactOnly: boolean }) => {
      const { searchText, exactOnly } = typeof arg === 'string' ? { searchText: arg, exactOnly: false } : arg;
      const norm = (t: string) => t.replace(/\s+/g, ' ').trim().toLowerCase();
      const want = norm(searchText);
      const seen = new Set<Element>();
      const tiers: HTMLElement[][] = [[], [], []];   // exact, prefix, substring
      for (const sel of ['button, [role="button"]', 'a[href]', '[role="link"], [role="menuitem"], [role="tab"]']) {
        for (const el of document.querySelectorAll(sel)) {
          if (seen.has(el)) continue;
          seen.add(el);
          const htmlEl = el as HTMLElement;
          const style = getComputedStyle(htmlEl);
          // getClientRects is empty for an element that is not rendered (itself or an ancestor display:none)
          if (style.display === 'none' || style.visibility === 'hidden' || htmlEl.getClientRects().length === 0) continue;
          if ((htmlEl as HTMLButtonElement).disabled || htmlEl.getAttribute('aria-disabled') === 'true') continue;
          const names = [norm(htmlEl.textContent || ''), norm(htmlEl.getAttribute('aria-label') || '')];
          const rank = names.some(n => n === want) ? 0 : names.some(n => n.startsWith(want)) ? 1 : names.some(n => n.includes(want)) ? 2 : -1;
          if (rank >= 0) tiers[rank].push(htmlEl);
        }
      }
      const best = tiers.find(t => t.length);
      if (!best) return null;
      if (best === tiers[0] || (best.length === 1 && !exactOnly)) return best[0];
      return {
        ambiguous: best.slice(0, 5).map(el => `<${el.tagName.toLowerCase()}> "${(el.textContent || el.getAttribute('aria-label') || '').replace(/\s+/g, ' ').trim().slice(0, 40)}"`),
      };
    }, exactOnly ? { searchText: text, exactOnly } : text);
    const el = h.asElement();
    if (el) return { el };
    const v = await h.jsonValue().catch(() => null) as { ambiguous?: string[] } | null;
    return v?.ambiguous ? { ambiguous: v.ambiguous.map(quoteScreenText) } : null;
  }

  /**
   * clickByText's second pass in one frame: Playwright locators (role name, then any text), exact names before partial ones,
   * visible and enabled matches only. Several partial matches come back as a list of names, not a pick.
   */
  private async locatorByText(f: Frame, text: string, exactOnly = false): Promise<{ loc?: Locator; ambiguous?: string[] } | null> {
    const norm = (t: string) => t.replace(/\s+/g, ' ').trim().toLowerCase();
    for (const exact of [true, false]) {
      for (const locator of [
        f.getByRole('button', { name: text, exact }),
        f.getByRole('link', { name: text, exact }),
        f.getByRole('menuitem', { name: text, exact }),
        f.getByText(text, { exact }),
      ]) {
        const n = Math.min(await locator.count().catch(() => 0), 5);
        const usable: Locator[] = [];
        for (let i = 0; i < n; i++) {
          const el = locator.nth(i);
          if (await el.isVisible().catch(() => false) && await el.isEnabled().catch(() => false)) usable.push(el);
        }
        if (!usable.length) continue;
        if (exact || (usable.length === 1 && !exactOnly)) return { loc: usable[0] };
        const texts = await Promise.all(usable.map(async el => ((await el.textContent().catch(() => '')) ?? '').replace(/\s+/g, ' ').trim()));
        // Playwright's exact pass is case-sensitive: text that differs only in case or spacing is still that text.
        const same = exactOnly ? texts.findIndex(t => norm(t) === norm(text)) : -1;
        if (same !== -1) return { loc: usable[same] };
        return { ambiguous: texts.map(t => quoteScreenText(t.slice(0, 40))) };
      }
    }
    return null;
  }

  /**
   * Type text into a field identified by CSS selector.
   *
   * fill() replaces the field's content, content-editable divs (like Gmail
   * compose body) included; a field that refuses it is clicked, select-all,
   * then typed into.
   */
  async typeInField(selector: string, text: string, inFrame?: string): Promise<CDPInteractionResult> {
    let f = this.requirePage().mainFrame();
    try {
      const w = await this.frameWith(selector, inFrame);
      if ('fail' in w) return w.fail;
      f = w.f;
    } catch { /* a bad selector: the fill below reports it */ }
    return this.typeIn(f, selector, text);
  }

  /**
   * typeInField within one frame. A wrapper around the field (a styled div) is resolved to the input inside it, for the fill and
   * for the read-back. The keys fallback types only where the focus is editable: otherwise the text would go to whatever else has focus.
   */
  private async typeIn(f: Frame, selector: string, text: string): Promise<CDPInteractionResult> {
    const pg = this.requirePage();
    const frame = this.frameUrl(f);
    const named = f.locator(selector).first();
    const field = await editableOf(named);
    try {
      await this.moveCursorToSelector(selector, f);
      // Try fill() first — works for inputs, textareas, and [contenteditable]
      await (field ?? named).fill(text, { timeout: 5000, force: true });
      return { success: true, method: 'playwright.fill', read: readerOf(field ?? named), frame };
    } catch {
      // Fall back to click + clear + type for stubborn elements
      try {
        await (field ?? named).click({ timeout: 3000, force: true });
        const editable = await f.evaluate(() => {
          const a = document.activeElement as HTMLElement | null;
          return !!a && (a.isContentEditable || /^(input|textarea)$/i.test(a.tagName));
        }).catch(() => false);
        if (!editable) {
          return { success: false, error: `"${selector}" is not an editable field and clicking it did not focus one; nothing was typed. Use the input inside it` };
        }
        await pg.keyboard.press('Control+a');
        await pg.keyboard.type(text, { delay: 20 });
        return { success: true, method: 'playwright.type', read: readerOf(field ?? f.locator(':focus').first()), frame };
      } catch (err) {
        return {
          success: false,
          error: `Type failed on "${selector}": ${err instanceof Error ? err.message : String(err)}`,
        };
      }
    }
  }

  /**
   * Type into a field found by its label or aria-label. As a step of a batch (core/exact-names.ts) only a field whose label
   * IS `label` (case and spacing aside) is typed into: one whose label only holds it is named, not filled.
   */
  async typeByLabel(label: string, text: string, inFrame?: string): Promise<CDPInteractionResult> {
    this.requirePage();
    try {
      // Per frame, main first: Playwright's getByLabel() (handles <label>, aria-label, aria-labelledby), then our custom label finder.
      const exactOnly = exactNamesOnly();
      const closest: string[] = [];
      const hit = await this.inFrames(async (f): Promise<Locator | string | null> => {
        if (exactOnly) {
          const whole = new RegExp(`^\\s*${label.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+')}\\s*$`, 'i');
          for (const named of [f.getByLabel(whole), f.getByPlaceholder(whole)]) if ((await named.count()) > 0) return named.first();
          const part = f.getByLabel(label);
          for (let i = 0, n = Math.min(await part.count().catch(() => 0), 3); i < n; i++) {
            closest.push(await part.nth(i).evaluate((el: Element) => el.getAttribute('aria-label') || (el as HTMLInputElement).labels?.[0]?.textContent || (el as HTMLInputElement).placeholder || '', undefined, { timeout: 1000 }).catch(() => ''));
          }
          return null;
        }
        const locator = f.getByLabel(label);
        if ((await locator.count()) > 0) return locator.first();
        return (await this.findFieldByLabel(label, f))?.selector || null;
      }, { frame: inFrame });
      if (!hit && closest.length) {
        noteInexact(label, closest);
        return { success: false, error: `no field is labelled exactly "${label}", nothing was typed; the closest: ${closest.filter(Boolean).map(c => quoteScreenText(c.replace(/\s+/g, ' ').trim().slice(0, 40))).join(', ')}. Give its full label, or its selector` };
      }
      if (!hit) return { success: false, error: `field not found with label "${label}" in ${await this.searched(inFrame)}` };
      if ('foreign' in hit) return this.foreign(hit.foreign);
      if (typeof hit.hit === 'string') return this.typeIn(hit.frame, hit.hit, text);

      const field = (await editableOf(hit.hit)) ?? hit.hit;   // a label can name a wrapper: fill and read the input inside it
      await field.fill(text, { timeout: 5000, force: true });
      return { success: true, method: 'playwright.getByLabel', read: readerOf(field), frame: this.frameUrl(hit.frame) };
    } catch (err) {
      return {
        success: false,
        error: `typeByLabel("${label}") failed: ${err instanceof Error ? err.message : String(err)}`,
      };
    }
  }

  async focus(selector: string): Promise<CDPInteractionResult> {
    const pg = this.requirePage();
    try {
      await this.moveCursorToSelector(selector);
      await pg.focus(selector, { timeout: 3000 });
      return { success: true, method: 'playwright.focus' };
    } catch (err) {
      return {
        success: false,
        error: `Focus failed on "${selector}": ${err instanceof Error ? err.message : String(err)}`,
      };
    }
  }

  /**
   * Select an option in a <select> dropdown.
   *
   * @param selector CSS selector for the <select> element
   * @param valueOrLabel Option value or visible text to select
   */
  async selectOption(
    selector: string,
    valueOrLabel: string,
    inFrame?: string,
  ): Promise<CDPInteractionResult> {
    this.requirePage();
    try {
      const w = await this.frameWith(selector, inFrame);
      if ('fail' in w) return w.fail;
      const f = w.f;
      // Try by value first, then by label
      const selected = await f.selectOption(selector, valueOrLabel, { timeout: 3000 });
      if (selected.length === 0) {
        await f.selectOption(selector, { label: valueOrLabel }, { timeout: 3000 });
      }
      return { success: true, method: 'playwright.selectOption', value: valueOrLabel, read: readerOf(f.locator(selector).first()), frame: this.frameUrl(f) };
    } catch (err) {
      return {
        success: false,
        error: `Select failed on "${selector}": ${err instanceof Error ? err.message : String(err)}`,
      };
    }
  }

  /**
   * Press a keyboard key (while the page has focus).
   */
  async pressKey(key: string): Promise<CDPInteractionResult> {
    const pg = this.requirePage();
    try {
      await pg.keyboard.press(key);
      return { success: true, method: 'playwright.keyboard.press' };
    } catch (err) {
      return {
        success: false,
        error: `Key press "${key}" failed: ${err instanceof Error ? err.message : String(err)}`,
      };
    }
  }

  // ════════════════════════════════════════════════════════════════════
  // PAGE STATE
  // ════════════════════════════════════════════════════════════════════

  async getUrl(): Promise<string | null> {
    if (!this.activePage) return null;
    try {
      return this.activePage.url();
    } catch {
      return null;
    }
  }

  async getTitle(): Promise<string | null> {
    if (!this.activePage) return null;
    try {
      return await this.activePage.title();
    } catch {
      return null;
    }
  }

  /**
   * The visible, interactive elements on the page (at most 50).
   * Useful for building context for an LLM without screenshots.
   */
  async getInteractiveElements(frame: Frame = this.requirePage().mainFrame()): Promise<DOMElementInfo[]> {
    return frame.evaluate(() => {
      const interactiveSelectors = [
        'a[href]',
        'button',
        'input',
        'textarea',
        'select',
        '[role="button"]',
        '[role="link"]',
        '[role="menuitem"]',
        '[role="tab"]',
        '[role="checkbox"]',
        '[role="radio"]',
        '[role="textbox"]',
        '[role="combobox"]',
        '[contenteditable="true"]',
        '[tabindex]:not([tabindex="-1"])',
      ];

      const sel = interactiveSelectors.join(', ');
      const elements = document.querySelectorAll(sel);
      const results: any[] = [];

      // When viewport is 0x0 (background tab via CDP), skip bounds filtering
      const hasViewport = window.innerWidth > 0 && window.innerHeight > 0;

      for (const el of elements) {
        const htmlEl = el as HTMLElement;
        const rect = htmlEl.getBoundingClientRect();

        // Always skip zero-size elements (display:none, collapsed, etc.)
        if (rect.width <= 0 || rect.height <= 0) continue;
        // Only check viewport bounds when viewport is valid (not background tab)
        if (hasViewport) {
          if (rect.bottom < 0 || rect.top > window.innerHeight) continue;
          if (rect.right < 0 || rect.left > window.innerWidth) continue;
        }
        const style = getComputedStyle(htmlEl);
        if (style.visibility === 'hidden' || style.display === 'none') continue;

        // What the control holds, decided here so a password or card value never crosses CDP: those give filled/empty only.
        const cut = (t: string, n = 80) => (t.length > n ? `${t.slice(0, n - 1)}…` : t);
        let state: { value?: string; flag?: string; invalid?: string } | undefined;
        const tag = htmlEl.tagName.toLowerCase();
        const kind = (htmlEl as HTMLInputElement).type || '';
        const role = htmlEl.getAttribute('role') || '';
        const secret = kind === 'password'
          || (htmlEl.getAttribute('autocomplete') || '').toLowerCase().split(/\s+/).some(t => /^(cc-|one-time-code$|current-password$|new-password$)/.test(t));
        const editable = htmlEl.matches('[contenteditable]:not([contenteditable=false])') || role === 'textbox';
        if (tag === 'input' && !['button', 'submit', 'reset', 'image', 'file', 'hidden', 'range', 'color'].includes(kind) || tag === 'textarea' || tag === 'select' || editable
          || role === 'checkbox' || role === 'radio') {
          if (tag === 'input' && (kind === 'checkbox' || kind === 'radio') || (tag !== 'input' && (role === 'checkbox' || role === 'radio'))) {
            const on = tag === 'input' ? (htmlEl as HTMLInputElement).checked : htmlEl.getAttribute('aria-checked') === 'true';
            state = { flag: on ? '(checked)' : '(unchecked)' };
          } else {
            const raw = tag === 'select'
              ? [...(htmlEl as HTMLSelectElement).selectedOptions].slice(0, 5).map(o => (o.text || '').trim()).join(', ')
              : tag === 'input' || tag === 'textarea' ? (htmlEl as HTMLInputElement).value : (htmlEl.innerText || '');
            if (secret) state = { flag: raw ? '(filled)' : '(empty)' };
            else if (raw.trim()) state = { value: cut(raw.replace(/\s+/g, ' ').trim()) };
            else state = { flag: '(empty)' };
          }
          const field = htmlEl as HTMLInputElement;
          const native = !field.checkValidity || field.checkValidity() ? '' : (field.validationMessage || '');
          if (native || htmlEl.getAttribute('aria-invalid') === 'true') state.invalid = secret ? '' : cut(native, 100);
        }

        results.push({
          selector: htmlEl.id ? `#${htmlEl.id}` : '',
          tagName: htmlEl.tagName.toLowerCase(),
          text: (htmlEl.textContent || '').trim().substring(0, 60),
          id: htmlEl.id || '',
          className: typeof htmlEl.className === 'string' ? htmlEl.className.substring(0, 80) : '',
          role: htmlEl.getAttribute('role') || '',
          ariaLabel: htmlEl.getAttribute('aria-label') || '',
          type: (htmlEl as HTMLInputElement).type || '',
          placeholder: (htmlEl as HTMLInputElement).placeholder || '',
          name: htmlEl.getAttribute('name') || '',
          bounds: {
            x: Math.round(rect.x),
            y: Math.round(rect.y),
            width: Math.round(rect.width),
            height: Math.round(rect.height),
          },
          isVisible: true,
          isEnabled: !(htmlEl as HTMLInputElement).disabled,
          state,
        });

        if (results.length >= 50) break;
      }

      return results;
    });
  }

  /**
   * Get a text representation of the page's interactive elements.
   * Formatted for LLM consumption — compact, informative.
   */
  async getPageContext(inFrame?: string): Promise<string> {
    try {
      const url = await this.getUrl();
      const title = await this.getTitle();
      const elements = await this.getInteractiveElements();

      let context = `PAGE: "${title}" at ${url}\n\n`;

      // Prioritize inputs/buttons/selects over links to keep context manageable
      const inputs = elements.filter(e => ['input', 'textarea', 'select'].includes(e.tagName));
      const buttons = elements.filter(e => e.tagName === 'button' || e.role === 'button');
      const links = elements.filter(e => e.tagName === 'a' && e.role !== 'button');
      const other = elements.filter(e => !inputs.includes(e) && !buttons.includes(e) && !links.includes(e));

      // Always show all inputs, buttons, and other elements; limit links to 40
      const shown = [...inputs, ...buttons, ...other, ...links.slice(0, 40)];
      const hiddenLinks = links.length > 40 ? links.length - 40 : 0;

      context += `INTERACTIVE ELEMENTS (${shown.length}${hiddenLinks > 0 ? `, +${hiddenLinks} more links` : ''}):\n`;

      const line = (el: DOMElementInfo, dx = 0, dy = 0) => {
        const label = el.ariaLabel || el.text || el.placeholder || el.name || el.id || '(unnamed)';
        const typeInfo = el.type ? ` type="${el.type}"` : '';
        const roleInfo = el.role ? ` role="${el.role}"` : '';
        const st = el.state;
        // The value is the page's text: quoted like any screen text, so it cannot end the line or pass for another one.
        const shown = !st ? '' : [st.value !== undefined ? `= ${quoteScreenText(st.value)}` : st.flag,
          st.invalid === undefined ? '' : st.invalid ? `(invalid: ${quoteScreenText(st.invalid)})` : '(invalid)'].filter(Boolean).join(' ');
        return `  [${el.tagName}${typeInfo}${roleInfo}] "${label}"${el.id ? ` #${el.id}` : ''}${shown ? ` ${shown}` : ''} @${el.bounds.x + dx},${el.bounds.y + dy}\n`;
      };
      for (const el of shown) context += line(el);

      // Iframes: their controls are not in the page's DOM; positions are offset by the iframe's own (#398). At most
      // IFRAME_LINES in all, so a page full of ad and social frames does not bury its own controls. A cross-origin iframe
      // (an ad, a third-party widget) is only counted, unless the caller named it with `inFrame`.
      const kids = await this.childFrames();
      const found = await Promise.all(kids.map(f => this.probe(Promise.all([
        this.getInteractiveElements(f), f.frameElement().then(e => e.boundingBox()),
      ]))));
      let room = IFRAME_LINES, more = 0, moreIn = 0;
      for (const [i, f] of kids.entries()) {
        const [els, box] = found[i] ?? [[], null];
        if (!els.length) continue;
        const label = frameLabel(f);
        const head = `${label}${f.name() ? ` name=${quoteScreenText(f.name())}` : ''}`;
        const own = this.sameOrigin(f);
        if (!own && !(inFrame && named(f, inFrame))) {
          context += `\nCROSS-ORIGIN IFRAME ${head}: ${els.length} control${els.length === 1 ? '' : 's'}, not listed. To list or act in it, pass frame:"${label}"\n`;
          continue;
        }
        const listed = els.slice(0, room);
        room -= listed.length;
        if (listed.length < els.length) { more += els.length - listed.length; moreIn++; }
        if (!listed.length) continue;
        context += `\nIFRAME ${head} (${els.length}; ${own ? 'click / type / read_text reach these' : `act in it with frame:"${label}"`}):\n`;
        for (const el of listed) context += line(el, Math.round(box?.x ?? 0), Math.round(box?.y ?? 0));
      }
      if (more) context += `\n+${more} more in ${moreIn} iframe${moreIn === 1 ? '' : 's'}, not listed\n`;

      return context;
    } catch (err) {
      return `(CDPDriver page context unavailable: ${err})`;
    }
  }

  // ════════════════════════════════════════════════════════════════════
  // SCRIPT EVALUATION
  // ════════════════════════════════════════════════════════════════════

  /**
   * Read text content from a DOM element (safe, parameterized — no CSS injection risk).
   * @param selector CSS selector for the target element (default: 'body')
   * @param maxLength Maximum characters to return (default: 3000)
   */
  async readText(selector = 'body', maxLength = 3000, inFrame?: string): Promise<string> {
    const main = this.requirePage().mainFrame();
    // null: no such element in that frame. Cut inside the page, so a long page's full text never crosses CDP.
    const read = (f: Frame, max: number) => f.evaluate(pageReadText, { sel: selector, max });
    // With `inFrame`: only the iframes it names. Without: the page, then its same-origin iframes (an iframe's text is not
    // in its parent's innerText), each in the room left and at most IFRAME_TEXT_CHARS; a cross-origin one is named, not read.
    const kids = await this.childFrames();
    const own = inFrame ? null : await read(main, maxLength);
    let out = own ?? '';
    let unread = 0;
    const foreign = new Set<string>();
    let reached = 0;
    for (const f of kids) {
      if (inFrame ? !named(f, inFrame) : !this.sameOrigin(f)) {
        if (!inFrame) foreign.add(frameLabel(f));
        continue;
      }
      reached++;
      const room = Math.min(IFRAME_TEXT_CHARS, maxLength - out.length);
      if (room <= 0) { unread++; continue; }
      const t = await this.probe(read(f, room));
      if (t) out += `${out ? '\n\n' : ''}--- iframe ${frameLabel(f)} ---\n${t}`;
    }
    if (inFrame && !reached) return `[no iframe on this page has a URL holding "${inFrame}"]`;
    const notes = [
      unread ? `[+${unread} iframe${unread === 1 ? '' : 's'} not read: past the ${maxLength}-character limit. Read one with a selector inside it]` : '',
      foreign.size ? `[cross-origin iframe${foreign.size === 1 ? '' : 's'} not read: ${[...foreign].join(', ')}. To read one, pass frame:"<its origin>"]` : '',
    ].filter(Boolean).join('\n');
    if (own === null && !out) throw new Error(`element not found: "${selector}" in ${await this.searched(inFrame)}`);   // a miss is an error, not page content
    if (own === '' && !out) out = '[page has no visible text yet]';   // an empty read is said, never filled with script text
    out = out.substring(0, maxLength);
    return notes ? `${out}\n\n${notes}` : out;
  }

  /**
   * Evaluate arbitrary JavaScript in the page context.
   * Use this for custom interactions not covered by the standard methods.
   *
   * @param script JavaScript code to evaluate
   * @returns The return value of the script, serialized
   */
  async evaluate<T = any>(script: string): Promise<T> {
    const pg = this.requirePage();
    return pg.evaluate(script);
  }

  /**
   * Wait for a selector to appear on the page.
   */
  async waitForSelector(
    selector: string,
    timeoutMs = 10_000,
    inFrame?: string,
  ): Promise<CDPInteractionResult> {
    this.requirePage();
    try {
      // Polled across the frames inFrames searches: an iframe may also attach while we wait (#398). A match only in a
      // cross-origin iframe does not end the wait: the page's own may still appear.
      const deadline = Date.now() + timeoutMs;
      for (;;) {
        const hit = await this.inFrames(f => f.locator(selector).first().isVisible(), { frame: inFrame });
        if (hit && 'hit' in hit) return { success: true, frame: this.frameUrl(hit.frame) };
        if (Date.now() >= deadline) {
          if (hit) return this.foreign(hit.foreign);
          return { success: false, error: `timed out waiting for "${selector}": not visible in ${await this.searched(inFrame)} after ${timeoutMs}ms` };
        }
        await new Promise(r => setTimeout(r, 250));
      }
    } catch (err) {
      return {
        success: false,
        error: `timed out waiting for "${selector}": ${err instanceof Error ? err.message : String(err)}`,
      };
    }
  }

  // ════════════════════════════════════════════════════════════════════
  // CLEANUP
  // ════════════════════════════════════════════════════════════════════

  /** Session end: close the agent's browser if THIS server launched it (never one it only connected to). */
  async closeAgentBrowser(): Promise<void> {
    // The live connection only while it is the agent browser's own; otherwise the close goes to the recorded port.
    await closeOwnedAgentBrowser(this.connectionMode === 'dedicated' ? this.browser : null);
  }

  /**
   * Disconnect from the browser.
   * Only closes the CDP connection if we own it — doesn't close the user's browser.
   */
  async disconnect(): Promise<void> {
    if (this.ownsBrowser && this.browser) {
      try {
        await this.browser.close();
      } catch { /* Browser may already be closed */ }
    }
    this.browser = null;
    this.activePage = null;
    this.connected = false;
    this.cursorInjected = false;
  }

  getPage(): Page | null {
    return this.activePage;
  }

  // ════════════════════════════════════════════════════════════════════
  // PRIVATE
  // ════════════════════════════════════════════════════════════════════

  private async ensureCursorOverlay(): Promise<void> {
    const pg = this.requirePage();
    if (this.cursorInjected) return;
    try {
      await pg.evaluate(() => {
        if (document.getElementById('__clawd_cursor')) return;
        const cursor = document.createElement('div');
        cursor.id = '__clawd_cursor';
        cursor.style.position = 'fixed';
        cursor.style.width = '12px';
        cursor.style.height = '12px';
        cursor.style.borderRadius = '50%';
        cursor.style.background = '#ff6b6b';
        cursor.style.boxShadow = '0 0 6px rgba(0,0,0,0.4)';
        cursor.style.zIndex = '2147483647';
        cursor.style.pointerEvents = 'none';
        cursor.style.transform = 'translate(-50%, -50%)';
        cursor.style.left = '10px';
        cursor.style.top = '10px';
        const label = document.createElement('div');
        label.id = '__clawd_cursor_label';
        label.textContent = 'Clawd';
        label.style.position = 'fixed';
        label.style.fontSize = '10px';
        label.style.fontFamily = 'sans-serif';
        label.style.color = '#ff6b6b';
        label.style.zIndex = '2147483647';
        label.style.pointerEvents = 'none';
        label.style.transform = 'translate(6px, -18px)';
        label.style.left = '10px';
        label.style.top = '10px';
        document.body.appendChild(cursor);
        document.body.appendChild(label);
      });
      this.cursorInjected = true;
    } catch (err) {
      console.debug(`[CDPDriver] Cursor overlay injection failed: ${err}`);
    }
  }

  private async moveVirtualCursor(x: number, y: number): Promise<void> {
    const pg = this.requirePage();
    try {
      await this.ensureCursorOverlay();
      await pg.evaluate(({ x, y }) => {
        const cursor = document.getElementById('__clawd_cursor');
        const label = document.getElementById('__clawd_cursor_label');
        if (cursor) {
          cursor.style.left = `${x}px`;
          cursor.style.top = `${y}px`;
        }
        if (label) {
          label.style.left = `${x}px`;
          label.style.top = `${y}px`;
        }
      }, { x, y });
    } catch (err) {
      console.debug(`[CDPDriver] moveVirtualCursor failed: ${err}`);
    }
  }

  private async moveCursorToSelector(selector: string, frame: Frame = this.requirePage().mainFrame()): Promise<void> {
    try {
      const box = await frame.locator(selector).first().boundingBox();
      if (box) {
        await this.moveVirtualCursor(Math.round(box.x + box.width / 2), Math.round(box.y + box.height / 2));
      }
    } catch (err) {
      console.debug(`[CDPDriver] moveCursorToSelector failed: ${err}`);
    }
  }

  /**
   * The page's rendered iframes, in document order: same-origin and cross-origin alike (Playwright attaches out-of-process
   * iframes over CDP). document.querySelector and page locators stop at an iframe's edge, so a by-name action that only
   * searched the page missed every control inside one (#398). A hidden or zero-size iframe (a tracker, a preloaded widget)
   * is left out: its text is not on screen and its controls cannot be seen. Its owner element is checked in the parent
   * frame, not against the viewport: a background tab reports a 0x0 viewport.
   */
  private async childFrames(): Promise<Frame[]> {
    const pg = this.requirePage();
    const kids = pg.frames().filter(f => f !== pg.mainFrame());
    const shown = await Promise.all(kids.map(f => this.probe(f.frameElement().then(e => e.evaluate((el: Element) => {
      const s = getComputedStyle(el);
      const r = el.getBoundingClientRect();
      return s.display !== 'none' && s.visibility !== 'hidden' && r.width > 0 && r.height > 0;
    })))));
    return kids.filter((_, i) => shown[i]);
  }

  /** One iframe's answer, or null if it throws (detached, navigated) or hangs past CHILD_FRAME_MS (a busy cross-origin ad). */
  private async probe<T>(p: Promise<T>): Promise<T | null> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<null>(r => { timer = setTimeout(() => r(null), CHILD_FRAME_MS); });
    try { return await Promise.race([p.catch(() => null), late]); } finally { clearTimeout(timer); }
  }

  /**
   * Whether an iframe's content is the page's own: it and every iframe above it share the main frame's origin. Only these are
   * searched without the caller naming them; an ad or a third-party widget is cross-origin.
   */
  private sameOrigin(f: Frame): boolean {
    const main = this.requirePage().mainFrame();
    const top = frameOrigin(main);
    for (let x: Frame | null = f; x && x !== main; x = x.parentFrame()) {
      if (top === 'null' || frameOrigin(x) !== top) return false;
    }
    return true;
  }

  /**
   * Where `find` finds something. Without `frame`: the main frame first (its errors are the
   * caller's), so a match there always wins; then the same-origin iframes. A cross-origin iframe is only looked in to say
   * the match is there ({foreign}): it is never acted in unless named. With `frame`: only the iframes whose URL holds it,
   * whatever their origin. An iframe is a probe(), and none is started once `deadline` has passed. `find` only looks: the
   * caller acts on the hit, so an abandoned probe never acts late.
   */
  private async inFrames<T>(
    find: (f: Frame) => Promise<T | null | undefined | false>,
    { deadline = Infinity, frame }: { deadline?: number; frame?: string } = {},
  ): Promise<{ hit: T; frame: Frame } | { foreign: Frame } | null> {
    const main = this.requirePage().mainFrame();
    if (!frame) {
      const first = await find(main);
      if (first) return { hit: first, frame: main };
    }
    const kids = await this.childFrames();
    for (const f of kids.filter(k => (frame ? named(k, frame) : this.sameOrigin(k)))) {
      if (Date.now() >= deadline) return null;
      const hit = await this.probe(find(f));
      if (hit) return { hit, frame: f };
    }
    if (frame) return null;
    for (const f of kids.filter(k => !this.sameOrigin(k))) {
      if (Date.now() >= deadline) break;
      if (await this.probe(find(f))) return { foreign: f };
    }
    return null;
  }

  /** The refusal for a match that is only in a cross-origin iframe: it names the iframe, and how to act there on purpose. */
  private foreign(f: Frame): CDPInteractionResult {
    const o = frameLabel(f);
    return {
      success: false,
      error: `the only match is in a cross-origin iframe (${o}); nothing was done there, since an iframe from another site (an ad, a widget) is not acted in automatically. If it is the one you mean, pass frame:"${o}"`,
    };
  }

  /**
   * The frame holding `selector`. Without `frame`: the main frame when it has one, or gets one within MAIN_SETTLE_MS (the
   * agent may act before the page's own element renders, while an unrelated widget iframe already has a match); else the
   * first same-origin iframe that does; else the main frame, so Playwright's own wait and error apply there. A match only
   * in a cross-origin iframe is refused. With `frame`: the first iframe it names that holds one.
   */
  private async frameWith(selector: string, frame?: string): Promise<{ f: Frame } | { fail: CDPInteractionResult }> {
    const main = this.requirePage().mainFrame();
    const has = async (f: Frame) => (await f.locator(selector).count()) > 0;
    if (frame) {
      const hit = await this.inFrames(has, { frame });
      return hit && 'hit' in hit
        ? { f: hit.frame }
        : { fail: { success: false, error: `element not found: "${selector}" in ${await this.searched(frame)}` } };
    }
    const settle = Date.now() + MAIN_SETTLE_MS;
    while (!(await has(main))) {
      if (Date.now() >= settle) {
        const hit = await this.inFrames(has);
        if (!hit) return { f: main };
        return 'foreign' in hit ? { fail: this.foreign(hit.foreign) } : { f: hit.frame };
      }
      await new Promise(r => setTimeout(r, 100));
    }
    return { f: main };
  }

  /** For a result: the iframe's origin, or undefined for the page itself. */
  private frameUrl(f: Frame): string | undefined {
    return f === this.requirePage().mainFrame() ? undefined : frameLabel(f);
  }

  /** "the page" / "the page and its 2 iframes" / "the 1 iframe whose URL holds "x"", for a miss. */
  private async searched(frame?: string): Promise<string> {
    const kids = await this.childFrames();
    if (frame) {
      const n = kids.filter(k => named(k, frame)).length;
      return `the ${n} iframe${n === 1 ? '' : 's'} whose URL holds "${frame}"`;
    }
    const n = kids.length;
    return n ? `the page and its ${n} iframe${n === 1 ? '' : 's'}` : 'the page';
  }

  private requirePage(): Page {
    if (!this.activePage || !this.connected) {
      throw new Error(
        'CDPDriver: not connected. Call connect() first.',
      );
    }
    return this.activePage;
  }
}
