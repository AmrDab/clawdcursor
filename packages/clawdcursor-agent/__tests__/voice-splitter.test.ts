import { describe, it, expect } from 'vitest';
import { SAMPLE_RATE } from '../src/voice/engine';
import { ChunkSplitter, FRAME } from '../src/voice/splitter';

/** A tone with a speech-like envelope (a 4 Hz wobble, never fully quiet), `s` seconds. */
const speech = (s: number) => {
  const a = new Float32Array(Math.round(s * SAMPLE_RATE));
  for (let i = 0; i < a.length; i++) a[i] = 0.2 * (0.6 + 0.4 * Math.sin(2 * Math.PI * 4 * i / SAMPLE_RATE)) * Math.sin(2 * Math.PI * 180 * i / SAMPLE_RATE);
  return a;
};
const quiet = (s: number, level = 0.002) => {
  const a = new Float32Array(Math.round(s * SAMPLE_RATE));
  for (let i = 0; i < a.length; i++) a[i] = level * Math.sin(i * 12.9898);
  return a;
};
const cat = (...parts: Float32Array[]) => { const o = new Float32Array(parts.reduce((n, p) => n + p.length, 0)); let at = 0; for (const p of parts) { o.set(p, at); at += p.length; } return o; };
/** Feed in 100 ms pieces, as the microphone delivers them. */
function run(audio: Float32Array) {
  const sp = new ChunkSplitter();
  const closed: Float32Array[] = [];
  for (let at = 0; at < audio.length; at += 1600) closed.push(...sp.feed(audio.subarray(at, at + 1600)));
  return { closed, last: sp.flush() };
}
const seconds = (a: Float32Array | null) => (a ? a.length / SAMPLE_RATE : 0);

describe('chunk splitter', () => {
  it('cuts at a pause after 1.5 s of speech, in the quiet, and keeps every sample', () => {
    const audio = cat(speech(2), quiet(0.6), speech(2));
    const { closed, last } = run(audio);
    expect(closed).toHaveLength(1);
    expect(seconds(closed[0])).toBeGreaterThanOrEqual(2.29);   // all of the speech and 300 ms of the quiet
    expect(seconds(closed[0])).toBeLessThan(2.4);
    expect(seconds(closed[0]) + seconds(last)).toBeCloseTo(4.6, 1);
    // no word is cut: the first chunk ends in quiet, the last chunk begins at the quiet's end
    const tail = closed[0].subarray(closed[0].length - FRAME);
    expect(Math.max(...Array.from(tail).map(Math.abs))).toBeLessThan(0.01);
  });
  it('splits a 6 s utterance with two pauses into three parts', () => {
    const { closed, last } = run(cat(speech(1.8), quiet(0.5), speech(1.8), quiet(0.5), speech(1.4)));
    expect(closed).toHaveLength(2);
    expect(seconds(last)).toBeGreaterThan(1.3);
  });
  it('does not cut a pause that comes before 1.5 s of audio', () => {
    const { closed, last } = run(cat(speech(1), quiet(0.4), speech(1)));
    expect(closed).toHaveLength(0);
    expect(seconds(last)).toBeCloseTo(2.4, 1);
  });
  it('does not cut a short gap (under 300 ms) between words', () => {
    const { closed } = run(cat(speech(2), quiet(0.2), speech(2)));
    expect(closed).toHaveLength(0);
  });
  it('keeps one chunk for continuous speech', () => {
    const { closed, last } = run(speech(10));
    expect(closed).toHaveLength(0);
    expect(seconds(last)).toBeCloseTo(10, 1);
  });
  it('leading quiet does not start a chunk of its own', () => {
    const { closed, last } = run(cat(quiet(2), speech(1)));
    expect(closed).toHaveLength(0);
    expect(seconds(last)).toBeCloseTo(3, 1);
  });
  it('a recording of only quiet has nothing to decode', () => {
    const { closed, last } = run(quiet(3));
    expect(closed).toHaveLength(0);
    expect(last).toBeNull();
  });
  it('trailing quiet after the last cut is not a chunk', () => {
    const { closed, last } = run(cat(speech(2), quiet(1)));
    expect(closed).toHaveLength(1);
    expect(last).toBeNull();
  });
  it('is the same however the audio is chunked on the way in', () => {
    const audio = cat(speech(2), quiet(0.6), speech(2));
    const a = run(audio);
    const sp = new ChunkSplitter();
    const closed: Float32Array[] = [];
    for (let at = 0; at < audio.length; at += 777) closed.push(...sp.feed(audio.subarray(at, at + 777)));
    expect(closed.map(c => c.length)).toEqual(a.closed.map(c => c.length));
  });
});
