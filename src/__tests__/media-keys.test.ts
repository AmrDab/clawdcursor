/**
 * Media keys: the spoken and canonical names press the nut-js Audio keys on Windows and Linux (macOS has none: its media
 * keys are system events, not key codes, so a media name there is an unknown key and an agent is told so).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const h = vi.hoisted(() => ({ ops: [] as string[] }));

vi.mock('@nut-tree-fork/nut-js', async () => {
  const { Key } = await import('@nut-tree-fork/shared/dist/lib/enums/key.enum.js');
  const name = (k: unknown) => (Key as unknown as Record<number, string>)[k as number] ?? String(k);
  return {
    mouse: { config: {}, move: vi.fn(), click: vi.fn(), setPosition: vi.fn() },
    keyboard: {
      config: {},
      type: async (t: string) => { h.ops.push(`type ${t}`); },
      pressKey: async (...k: unknown[]) => { h.ops.push(`down ${k.map(name).join('+')}`); },
      releaseKey: async (...k: unknown[]) => { h.ops.push(`up ${k.map(name).join('+')}`); },
    },
    screen: { grab: vi.fn(), width: async () => 1920, height: async () => 1080 },
    Button: { LEFT: 0 },
    Key,
    Point: class { constructor(public x: number, public y: number) {} },
    Region: class { constructor(public l: number, public t: number, public w: number, public h: number) {} },
  };
});
vi.mock('sharp', () => ({ default: vi.fn() }));
vi.mock('../platform/ps-runner', () => ({ psRunner: { run: vi.fn(), start: vi.fn(), stop: vi.fn() } }));

import { normalizeKey } from '../platform/keys';
import { WindowsAdapter } from '../platform/windows';

const CASES: [string[], string][] = [
  [['playpause', 'play_pause', 'media_play_pause', 'AudioPlay'], 'AudioPlay'],
  [['nexttrack', 'next_track', 'medianext'], 'AudioNext'],
  [['prevtrack', 'previoustrack', 'mediaprev'], 'AudioPrev'],
  [['mute', 'volumemute', 'volume_mute'], 'AudioMute'],
  [['volumeup', 'volume_up'], 'AudioVolUp'],
  [['volumedown', 'volume_down'], 'AudioVolDown'],
];

describe('media key names', () => {
  it.each(CASES)('%j normalize to %s', (names, canon) => {
    for (const n of names) expect(normalizeKey(n)).toBe(canon);
  });
  beforeEach(() => { h.ops.length = 0; });
  it.each(CASES)('the Windows adapter presses %j as %s', async (names, canon) => {
    const win = new WindowsAdapter();
    for (const n of names) {
      h.ops.length = 0;
      await win.keyPress(n);
      expect(h.ops.join(' ; ')).toContain(canon);
    }
  });
});
