import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { checkHotkey, currentHotkey, runHotkey, type HotkeyIo } from '../src/voice/hotkey-cmd';
import { readRealtimeConfig, realtimeConfigPath } from '../src/voice/config';

let dir: string;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rt-hk-')); });
afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); });

function io(answers: string[], o: { isTTY?: boolean; platform?: string } = {}) {
  const lines: string[] = []; const asked: string[] = [];
  const x: HotkeyIo = { isTTY: o.isTTY ?? true, platform: o.platform ?? 'win32', out: l => lines.push(l), ask: async q => { asked.push(q); return answers.shift() ?? ''; } };
  return { x, lines, asked };
}

describe('clawdcursor hotkey', () => {
  it('shows the default, then asks for the keys with the wording the owner chose', async () => {
    const t = io(['Ctrl+Alt+F9']);
    expect(await runHotkey(undefined, { dataDir: dir }, t.x)).toBe(0);
    expect(t.lines[0]).toBe('Hold to talk: Ctrl+Win');
    expect(t.asked[0]).toMatch(/^Type the keys to hold to talk \(e\.g\. Ctrl\+Win, Ctrl\+Alt\+Space\)/);
    expect(readRealtimeConfig(dir).hotkey).toBe('Ctrl+Alt+F9');
  });
  it('a refused chord says why and asks again; an unparsable one too', async () => {
    const t = io(['Ctrl+Alt+Space', 'Ctrl+Win+F24', 'banana', 'Ctrl+Shift+F9']);
    expect(await runHotkey(undefined, { dataDir: dir }, t.x)).toBe(0);
    const text = t.lines.join('\n');
    expect(text).toMatch(/Claude desktop app/);
    expect(text).toMatch(/touchpad toggle/);
    expect(text).toMatch(/Unknown key|no modifier/);
    expect(t.asked.length).toBe(4);
    expect(readRealtimeConfig(dir).hotkey).toBe('Ctrl+Shift+F9');
  });
  it('Enter keeps the current one and saves nothing', async () => {
    expect(await runHotkey(undefined, { dataDir: dir }, io(['']).x)).toBe(0);
    expect(fs.existsSync(realtimeConfigPath(dir))).toBe(false);
  });
  it('without a terminal: the current hotkey and how to change it, nothing asked or saved', async () => {
    fs.writeFileSync(realtimeConfigPath(dir), JSON.stringify({ hotkey: 'Ctrl+Alt+F9' }));
    const t = io([], { isTTY: false });
    expect(await runHotkey(undefined, { dataDir: dir }, t.x)).toBe(0);
    expect(t.lines[0]).toBe('Hold to talk: Ctrl+Alt+F9');
    expect(t.lines.join('\n')).toMatch(/clawdcursor hotkey/);
    expect(t.asked).toEqual([]);
  });
  it('keys given on the command line are checked and saved, and a clash is exit 1', async () => {
    expect(await runHotkey('Ctrl+Shift+F9', { dataDir: dir }, io([], { isTTY: false }).x)).toBe(0);
    expect(readRealtimeConfig(dir).hotkey).toBe('Ctrl+Shift+F9');
    const t = io([], { isTTY: false });
    expect(await runHotkey('Win+L', { dataDir: dir }, t.x)).toBe(1);
    expect(t.lines.join('\n')).toMatch(/locks the PC/);
    expect(readRealtimeConfig(dir).hotkey).toBe('Ctrl+Shift+F9');
  });
  it('keeps the agent and model already saved', async () => {
    fs.writeFileSync(realtimeConfigPath(dir), JSON.stringify({ agent: 'claude', model: 'opus' }));
    await runHotkey('Ctrl+Shift+F9', { dataDir: dir }, io([]).x);
    expect(readRealtimeConfig(dir)).toEqual({ agent: 'claude', model: 'opus', hotkey: 'Ctrl+Shift+F9' });
  });
  it('names the default per OS, and checkHotkey reads as the person would', () => {
    expect(currentHotkey(dir, 'darwin')).toBe('Ctrl+Cmd');
    expect(currentHotkey(dir, 'linux')).toBe('Ctrl+Super');
    expect(checkHotkey('ctrl+win', 'win32')).toEqual({ ok: 'Ctrl+Win' });
  });
});
