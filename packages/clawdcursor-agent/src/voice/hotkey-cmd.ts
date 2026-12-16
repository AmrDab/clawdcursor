/**
 * `clawdcursor hotkey`: choose the keys held to talk. Saved in realtime.json (config.ts); `clawdcursor realtime --hotkey`
 * overrides it for one run. Typing only: the person types the chord (Ctrl+Win, Ctrl+Alt+F9); capturing a pressed chord
 * would need the keyboard hook and a way to tell "pressed" from "released", which is more than choosing a hotkey is worth.
 */
import * as readline from 'readline';
import type { CoreContext } from '../task';
import { readRealtimeConfig, writeRealtimeConfig } from './config';
import { defaultHotkey, describeHotkey, hotkeyClash, parseHotkey } from './hotkey';

export interface HotkeyIo { isTTY: boolean; platform: string; ask(question: string): Promise<string>; out(line: string): void }

function stdIo(): HotkeyIo {
  return {
    isTTY: process.stdin.isTTY === true && process.stdout.isTTY === true,
    platform: process.platform,
    out: l => process.stdout.write(`${l}\n`),
    ask: q => new Promise(resolve => {
      const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
      rl.question(q, a => { rl.close(); resolve(a.trim()); });
    }),
  };
}

/** The hotkey now in use, as it reads on this OS. */
export function currentHotkey(dataDir: string, platform: string): string {
  const spec = readRealtimeConfig(dataDir).hotkey ?? defaultHotkey(platform);
  try { return describeHotkey(parseHotkey(spec), platform); } catch { return spec; }
}

/** Why `spec` cannot be the hotkey, or null (and the parsed chord is returned through `ok`). */
export function checkHotkey(spec: string, platform: string): { ok: string } | { error: string } {
  try {
    const h = parseHotkey(spec);
    const clash = hotkeyClash(h, platform);
    return clash ? { error: clash } : { ok: describeHotkey(h, platform) };
  } catch (e) { return { error: (e as Error).message }; }
}

/** Returns the exit code. `arg` is a chord given on the command line (`clawdcursor hotkey Ctrl+Alt+F9`). */
export async function runHotkey(arg: string | undefined, ctx: Pick<CoreContext, 'dataDir'>, io: HotkeyIo = stdIo()): Promise<number> {
  const save = (spec: string): number => {
    const r = checkHotkey(spec, io.platform);
    if ('error' in r) { io.out(`That cannot be the hotkey: ${r.error}`); return 1; }
    writeRealtimeConfig(ctx.dataDir, { ...readRealtimeConfig(ctx.dataDir), hotkey: spec });
    io.out(`Hold ${r.ok} to talk. Saved; \`clawdcursor\` uses it from the next start.`);
    return 0;
  };
  if (arg) return save(arg);
  io.out(`Hold to talk: ${currentHotkey(ctx.dataDir, io.platform)}`);
  if (!io.isTTY) { io.out('Change it in a terminal with `clawdcursor hotkey`, or give the keys: `clawdcursor hotkey Ctrl+Alt+F9`.'); return 0; }
  for (;;) {
    const spec = await io.ask('Type the keys to hold to talk (e.g. Ctrl+Win, Ctrl+Alt+Space), or Enter to keep it: ');
    if (!spec) return 0;
    const r = checkHotkey(spec, io.platform);
    if ('error' in r) { io.out(`  That cannot be the hotkey: ${r.error}`); continue; }
    return save(spec);
  }
}
