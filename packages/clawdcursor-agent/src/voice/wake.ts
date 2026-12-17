/**
 * The wake word "hey realtime" is heard by the speech model realtime already loads (Parakeet): while dormant, each utterance's
 * first 2 s are transcribed and matched against the phrase (gate.ts matchWake; session.ts does the listening). That costs one
 * decode per utterance, so a computer that decodes slowly does not get it: at start, one decode of the same kind (2 s) is timed.
 */
import * as fs from 'fs';
import * as path from 'path';
import type { Recognizer } from './engine';
import { SAMPLE_RATE } from './engine';
import { voiceDir } from './models';

/**
 * A wake decode (2 s of audio) slower than this and the wake word is off on this computer. The wake phrase is heard only after a pause
 * (about 0.9 s), then decoded, and it should feel instant: 700 ms is roughly where the delay starts to be noticed. It also
 * bounds the load: with at most one wake decode per 3 s, 0.7 s is at worst 23% of a core, and a faster machine uses far
 * less. The decodes are one at a time and anything said meanwhile is skipped.
 */
export const WAKE_MAX_DECODE_MS = 700;
const PROBE_SECONDS = 2;
/** Timed decodes after the warm-up; the fastest counts (another process starting at the same moment must not decide it). */
const PROBES = 3;

export interface WakeStatus { ok: boolean; ms: number; at: string }
export const wakeStatusFile = (dataDir: string): string => path.join(voiceDir(dataDir), 'wake.json');

/** Low noise, the same every time: the encoder's work depends on the length of the audio, not on what is in it. */
function probeAudio(): Float32Array {
  const a = new Float32Array(Math.round(PROBE_SECONDS * SAMPLE_RATE));
  let x = 12345;
  for (let i = 0; i < a.length; i++) { x = (x * 1664525 + 1013904223) >>> 0; a[i] = (x / 4294967296 - 0.5) * 0.05; }
  return a;
}

/** Time a wake decode (the hotword stream, 2 s) on the loaded model. `now` is for tests. */
export async function probeWake(rec: Recognizer, now: () => number = () => performance.now()): Promise<WakeStatus> {
  const audio = probeAudio();
  const decode = (rec.transcribeWake ?? rec.transcribe).bind(rec);
  await decode(audio);   // the first decode on a model is slower than the rest
  let best = Infinity;
  for (let i = 0; i < PROBES; i++) {
    const t = now();
    await decode(audio);
    best = Math.min(best, now() - t);
  }
  return { ok: best <= WAKE_MAX_DECODE_MS, ms: Math.round(best), at: new Date().toISOString() };
}

/** What the last start found, for `clawdcursor doctor`. */
export function writeWakeStatus(dataDir: string, s: WakeStatus): void {
  try { fs.mkdirSync(voiceDir(dataDir), { recursive: true }); fs.writeFileSync(wakeStatusFile(dataDir), `${JSON.stringify(s)}\n`); } catch { /* only for doctor */ }
}
export function readWakeStatus(dataDir: string): WakeStatus | null {
  try {
    const s = JSON.parse(fs.readFileSync(wakeStatusFile(dataDir), 'utf8')) as Partial<WakeStatus>;
    return typeof s.ok === 'boolean' && typeof s.ms === 'number' ? { ok: s.ok, ms: s.ms, at: String(s.at ?? '') } : null;
  } catch { return null; }
}
