/**
 * Which X display a Linux server talks to when its host did not say.
 *
 * The MCP SDK's StdioClientTransport starts a server with only HOME, PATH, SHELL, TERM, USER and LOGNAME. With no
 * DISPLAY, nut-js prints "Could not open main display" and the process dies on the first screen call, so the host sees
 * only "Connection closed" (#522). An X socket in /tmp/.X11-unix says which displays are running; DISPLAY is set from
 * the lowest one before any native module opens the screen. With none, the server stays up and the screen tools say why.
 * Only a socket that is a real socket and belongs to this user or root counts: any local user can start an X server
 * under /tmp/.X11-unix, and picking theirs would send our screenshots and typing to their display.
 */
import fs from 'fs';

export const NO_DISPLAY_MESSAGE =
  'no X display: set DISPLAY in the MCP server\'s env (for example "env": {"DISPLAY": ":0"})';

export interface DisplayDeps {
  env: Record<string, string | undefined>;
  platform: string;
  /** The names in /tmp/.X11-unix. */
  listSockets: () => string[];
  /** lstat of one name in /tmp/.X11-unix (never follows a link). */
  lstat: (name: string) => { isSocket(): boolean; uid: number };
  /** This process's uid; undefined where there is none. */
  getuid: () => number | undefined;
}

export interface ChosenDisplay { display: string; socket: string; uid: number }

const realDeps = (): DisplayDeps => ({
  env: process.env,
  platform: process.platform,
  listSockets: () => fs.readdirSync('/tmp/.X11-unix'),
  lstat: (name) => fs.lstatSync(`/tmp/.X11-unix/${name}`),
  getuid: () => process.getuid?.(),
});

/** True on Linux when neither an X nor a Wayland display is named. */
export function lacksDisplay(deps: Pick<DisplayDeps, 'env' | 'platform'> = realDeps()): boolean {
  return deps.platform === 'linux' && !deps.env.DISPLAY && !deps.env.WAYLAND_DISPLAY;
}

/**
 * On Linux with no DISPLAY and no WAYLAND_DISPLAY: sets DISPLAY to the lowest X socket owned by this user or root
 * (X0 first) and returns it with the socket and its owner. Returns null when nothing was changed.
 */
export function chooseLinuxDisplay(deps: DisplayDeps = realDeps()): ChosenDisplay | null {
  if (!lacksDisplay(deps)) return null;
  const me = deps.getuid();
  let names: string[];
  try { names = deps.listSockets(); } catch { return null; }
  const found: ChosenDisplay[] = [];
  for (const name of names) {
    const m = /^X(\d+)$/.exec(name);
    if (!m) continue;
    try {
      const st = deps.lstat(name);
      if (st.isSocket() && (st.uid === 0 || st.uid === me)) found.push({ display: `:${m[1]}`, socket: `/tmp/.X11-unix/${name}`, uid: st.uid });
    } catch { /* gone since the listing */ }
  }
  if (!found.length) return null;
  const pick = found.reduce((a, b) => (Number(b.display.slice(1)) < Number(a.display.slice(1)) ? b : a));
  deps.env.DISPLAY = pick.display;
  return pick;
}
