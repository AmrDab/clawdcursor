/**
 * Which browser is the agent's own: the one running on the agent's profile, and no other.
 *
 * The agent browser is started with `--user-data-dir=<agent profile>` and `--remote-debugging-port=0`. Started that way,
 * Chromium (Chrome and Edge, on every OS) picks a free port itself and writes `DevToolsActivePort` into the profile
 * folder: line 1 is the port, line 2 the browser's own `/devtools/browser/<id>` path, with an id made new at every start.
 * It writes the file only for port 0, so the agent browser has no fixed port.
 *
 * A browser is the agent's own only when the endpoint on the port in that file reports the same path in `/json/version`.
 * A port number alone proves nothing: whatever else listens on a port is never attached to. A file left by a browser
 * that has since exited names an id no running browser reports, so it is refused too.
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

let profileDirForTests: string | null = null;

/** The agent browser's profile folder, ~/.clawdcursor/cdp-profile: never a profile of the user's. */
export function agentProfileDir(): string {
  return profileDirForTests ?? path.join(os.homedir(), '.clawdcursor', 'cdp-profile');
}

/** For test code only. */
export function __setAgentProfileDirForTests(dir: string | null): void { profileDirForTests = dir; }

/** The agent browser's endpoint, proved: `wsUrl` is the browser's own socket, built from the profile's file. */
export interface AgentEndpoint { port: number; wsUrl: string }

/** What the browser on `profileDir` wrote at start; null when there is no file or it is not in Chromium's form. */
export function readActivePort(profileDir: string): { port: number; browserPath: string } | null {
  let text: string;
  try { text = fs.readFileSync(path.join(profileDir, 'DevToolsActivePort'), 'utf8'); } catch { return null; }
  const [first = '', second = ''] = text.split(/\r?\n/);
  const port = /^\d{1,5}$/.test(first.trim()) ? Number(first.trim()) : 0;
  const browserPath = second.trim();
  // The path must carry an id: a bare /devtools/browser is the same for every program and proves nothing.
  if (port < 1 || port > 65535 || !/^\/devtools\/browser\/[A-Za-z0-9-]{8,}$/.test(browserPath)) return null;
  return { port, browserPath };
}

/**
 * The agent browser's endpoint when one is running on `profileDir`, else null. One local file read, and one GET of
 * /json/version on the port that file names; nothing is attached to, and no port is asked when there is no file.
 */
export async function proveAgentBrowser(profileDir: string = agentProfileDir(), timeoutMs = 1500): Promise<AgentEndpoint | null> {
  const own = readActivePort(profileDir);
  if (!own) return null;
  try {
    const res = await fetch(`http://127.0.0.1:${own.port}/json/version`, { signal: AbortSignal.timeout(timeoutMs) });
    if (!res.ok) return null;
    const info = await res.json() as { webSocketDebuggerUrl?: unknown };
    if (typeof info?.webSocketDebuggerUrl !== 'string') return null;
    const said = new URL(info.webSocketDebuggerUrl);
    if (said.pathname !== own.browserPath || Number(said.port) !== own.port) return null;
    return { port: own.port, wsUrl: `ws://127.0.0.1:${own.port}${own.browserPath}` };
  } catch { return null; }
}

/** Wait for a browser just started on `profileDir` to come up and prove itself; null when it has not within `ms`. */
export async function waitForAgentBrowser(ms: number, profileDir: string = agentProfileDir()): Promise<AgentEndpoint | null> {
  const deadline = Date.now() + ms;
  for (;;) {
    const own = await proveAgentBrowser(profileDir);
    if (own || Date.now() >= deadline) return own;
    await new Promise(r => setTimeout(r, 400));
  }
}
