/**
 * Linux preflight for the web tasks, read-only. Chrome builds a page's accessibility tree on Linux only when the AT-SPI
 * bus reports an assistive tool (`org.a11y.Status` `IsEnabled`). When it is off, `accessibility find` on a page returns
 * nothing and no web task can pass, so they are skipped with the reason. The setting is never changed from here.
 */
import { tryRun } from './proc';

/** The one command that turns it on (it is what made Chrome build the tree on the Linux test VM); the owner runs it, the bench does not. */
export const A11Y_ENABLE_COMMAND = 'busctl --user set-property org.a11y.Bus /org/a11y/bus org.a11y.Status IsEnabled b true';

export type RunTool = (cmd: string, args: string[]) => Promise<string | null>;

/** The three tools print the boolean differently: `(<true>,)`, `b true`, `variant boolean true`. */
export function parseIsEnabled(out: string): boolean | null {
  const m = /\b(true|false)\b/.exec(out);
  return m ? m[1] === 'true' : null;
}

/** gdbus, then busctl, then dbus-send: the first one that is installed and answers. null when none does. */
export async function a11yIsEnabled(run: RunTool = tryRun): Promise<boolean | null> {
  const queries: Array<[string, string[]]> = [
    ['gdbus', ['call', '--session', '--dest', 'org.a11y.Bus', '--object-path', '/org/a11y/bus', '--method', 'org.freedesktop.DBus.Properties.Get', 'org.a11y.Status', 'IsEnabled']],
    ['busctl', ['--user', 'get-property', 'org.a11y.Bus', '/org/a11y/bus', 'org.a11y.Status', 'IsEnabled']],
    ['dbus-send', ['--session', '--print-reply', '--dest=org.a11y.Bus', '/org/a11y/bus', 'org.freedesktop.DBus.Properties.Get', 'string:org.a11y.Status', 'string:IsEnabled']],
  ];
  for (const [cmd, args] of queries) {
    const out = await run(cmd, args);
    const v = out === null ? null : parseIsEnabled(out);
    if (v !== null) return v;
  }
  return null;
}

/** Why the web tasks cannot run here, or null when they can (or this is not Linux). */
export async function webTasksBlocked(platform: string = process.platform, run: RunTool = tryRun): Promise<string | null> {
  if (platform !== 'linux') return null;
  const enabled = await a11yIsEnabled(run);
  if (enabled) return null;
  return `Chrome builds no web accessibility tree: the AT-SPI bus ${enabled === false ? 'reports IsEnabled is false' : 'could not be read (gdbus, busctl and dbus-send gave no answer)'}. Turn it on with: ${A11Y_ENABLE_COMMAND}`;
}
