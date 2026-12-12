/**
 * Which X display a Linux server talks to when its host did not say.
 *
 * The MCP SDK's StdioClientTransport starts a server with only HOME, PATH, SHELL, TERM, USER and LOGNAME. With no
 * DISPLAY, nut-js prints "Could not open main display" and the process dies on the first screen call, so the host sees
 * only "Connection closed" (#522). An X socket in /tmp/.X11-unix says which displays are running; DISPLAY is set from
 * the lowest one before any native module opens the screen. With none, the server stays up and the screen tools say why.
 */
import fs from 'fs';

export const NO_DISPLAY_MESSAGE =
  'no X display: set DISPLAY in the MCP server\'s env (for example "env": {"DISPLAY": ":0"})';

export interface DisplayDeps {
  env: Record<string, string | undefined>;
  platform: string;
  /** The names in /tmp/.X11-unix. */
  listSockets: () => string[];
}

const realDeps = (): DisplayDeps => ({
  env: process.env,
  platform: process.platform,
  listSockets: () => fs.readdirSync('/tmp/.X11-unix'),
});

/** True on Linux when neither an X nor a Wayland display is named. */
export function lacksDisplay(deps: Pick<DisplayDeps, 'env' | 'platform'> = realDeps()): boolean {
  return deps.platform === 'linux' && !deps.env.DISPLAY && !deps.env.WAYLAND_DISPLAY;
}

/**
 * On Linux with no DISPLAY and no WAYLAND_DISPLAY: sets DISPLAY to the lowest running X socket (X0 first) and returns
 * it (":0"). Returns null when nothing was changed.
 */
export function chooseLinuxDisplay(deps: DisplayDeps = realDeps()): string | null {
  if (!lacksDisplay(deps)) return null;
  let names: string[];
  try { names = deps.listSockets(); } catch { return null; }
  const numbers = names.map(n => /^X(\d+)$/.exec(n)).filter((m): m is RegExpExecArray => !!m).map(m => Number(m[1]));
  if (!numbers.length) return null;
  const display = `:${Math.min(...numbers)}`;
  deps.env.DISPLAY = display;
  return display;
}
