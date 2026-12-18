/**
 * Browser Configuration — centralised helpers for browser detection and CDP port.
 *
 * All files that need to know which browser processes to match, what CDP port
 * to connect to, or where the browser executable lives should import from here
 * instead of hardcoding values.
 */

export const DEFAULT_CDP_PORT = 9223;

/**
 * The agent's OWN browser has no fixed port. It is the browser running on the agent's profile
 * (`--user-data-dir=~/.clawdcursor/cdp-profile`), started on a port the browser picks itself, and it is used only when
 * clawdcursor can prove it is its own (agent-browser-proof.ts). A port number alone proves nothing.
 *
 * It stays apart from DEFAULT_CDP_PORT (9223), which is reserved for browsers the USER put on the wire (their own
 * launch flags, `relaunch_with_cdp`, the browser relay): attaching there means "driving the user's session" and gets
 * new-tab discipline.
 *
 * CLAWD_AGENT_CDP_PORT is for whoever starts the server and has started a browser for it (the bench and eval
 * harnesses do): that port then IS the agent's browser, on their word, and the profile is not consulted. Unset, the
 * default, there is no such port.
 */
export const NAMED_AGENT_CDP_PORT: number | undefined = (() => {
  const port = Number(process.env.CLAWD_AGENT_CDP_PORT ?? '');
  return Number.isInteger(port) && port >= 1 && port <= 65535 ? port : undefined;
})();

const DEFAULT_BROWSER_PROCESSES = ['msedge', 'chrome', 'chromium', 'firefox', 'brave', 'opera', 'arc', 'safari'];

export function getBrowserProcessNames(): string[] {
  return DEFAULT_BROWSER_PROCESSES;
}

/**
 * Is this process a web browser? Matches the bare executable name ("chrome",
 * "msedge.exe") and macOS's app display names ("Google Chrome", "Microsoft
 * Edge", "Brave Browser"), which an exact match against the list missed.
 */
export function isBrowserProcess(name: string | undefined | null): boolean {
  const n = String(name ?? '').toLowerCase().replace(/\.exe$/, '').trim();
  if (!n) return false;
  const names = getBrowserProcessNames().map(s => s.toLowerCase());
  if (names.includes(n)) return true;
  return n.split(/\s+/).some(w => names.includes(w) || w === 'edge');
}

const PLATFORM = process.platform;

export function getChromePaths(): string[] {
  if (PLATFORM === 'darwin') return ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'];
  if (PLATFORM === 'linux') return ['/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium', '/usr/bin/chromium-browser'];
  return [
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
  ];
}

export function getEdgePaths(): string[] {
  if (PLATFORM === 'darwin') return ['/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge'];
  if (PLATFORM === 'linux') return ['/usr/bin/microsoft-edge'];
  return [
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
  ];
}

/**
 * Attach/launch policy for the agent's browser, shared by EVERY tool that brings
 * one up (browser_connect / cdp_connect and navigate_browser). One policy means
 * one instance: navigate and connect land on the same driver, port and page.
 * CLAWD_AGENT_CDP_OFF=1 → attach-only (never launch a new instance).
 */
export function agentBrowserConnectOptions(): { launch: boolean; exePaths: string[] } {
  const launch = !/^(1|true)$/i.test(process.env.CLAWD_AGENT_CDP_OFF ?? '');
  return { launch, exePaths: [...getEdgePaths(), ...getChromePaths()] };
}
