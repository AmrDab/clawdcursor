/**
 * Splits a recording at natural pauses while it is still being made, so the parts can be transcribed during the hold and
 * only the last one is left to decode on release. A plain energy gate on 20 ms frames, no voice-detector model: a part
 * closes after about 300 ms of quiet once it holds at least 1.5 s of audio and some speech. The cut falls in the middle of
 * the quiet, never inside a word, and the next part starts right after it. When in doubt it keeps one part.
 */
import { SAMPLE_RATE } from './engine';

export const FRAME = SAMPLE_RATE / 50;               // 20 ms
export const MIN_CHUNK_SECONDS = 1.5;
export const PAUSE_SECONDS = 0.3;
const MIN_SPEECH_FRAMES = 5;                          // 100 ms of speech before a part may close
const FLOOR_MIN = 0.008;                              // never gate below this RMS (a quiet room's hiss is about 0.001-0.005)

export class ChunkSplitter {
  private pending = new Float32Array(0);              // samples not yet a whole frame
  private parts: Float32Array[] = [];                 // frames of the open chunk
  private frames = 0;
  private speechFrames = 0;
  private quietRun = 0;
  private noise = FLOOR_MIN / 2;                      // running estimate of the room's noise level

  /** Add samples; returns the chunks that closed because of them (usually none). */
  feed(samples: Float32Array): Float32Array[] {
    const buf = new Float32Array(this.pending.length + samples.length);
    buf.set(this.pending); buf.set(samples, this.pending.length);
    const closed: Float32Array[] = [];
    let at = 0;
    for (; at + FRAME <= buf.length; at += FRAME) {
      const frame = buf.subarray(at, at + FRAME);
      const quiet = this.isQuiet(frame);
      this.parts.push(frame.slice()); this.frames++;
      if (quiet) this.quietRun++; else { this.quietRun = 0; this.speechFrames++; }
      if (this.frames >= MIN_CHUNK_SECONDS * 50 && this.speechFrames >= MIN_SPEECH_FRAMES && this.quietRun >= PAUSE_SECONDS * 50) closed.push(this.close());
    }
    this.pending = buf.slice(at);
    return closed;
  }

  /** The audio after the last cut, or null when it holds no speech (only quiet). Call once, at release. */
  flush(): Float32Array | null {
    if (this.pending.length) { this.parts.push(this.pending); this.frames += this.pending.length / FRAME; this.pending = new Float32Array(0); }
    return this.speechFrames > 0 ? this.close() : null;
  }

  private isQuiet(frame: Float32Array): boolean {
    let sum = 0;
    for (let i = 0; i < frame.length; i++) sum += frame[i] * frame[i];
    const rms = Math.sqrt(sum / frame.length);
    const gate = Math.max(FLOOR_MIN, this.noise * 3);
    const quiet = rms < gate;
    // The noise level follows quiet frames only, up quickly enough to cope with a fan switching on, down at once.
    if (quiet) this.noise = rms < this.noise ? rms : this.noise + (rms - this.noise) * 0.05;
    return quiet;
  }

  private close(): Float32Array {
    const out = new Float32Array(this.parts.reduce((n, p) => n + p.length, 0));
    let at = 0;
    for (const p of this.parts) { out.set(p, at); at += p.length; }
    this.parts = []; this.frames = 0; this.speechFrames = 0; this.quietRun = 0;
    return out;
  }
}
