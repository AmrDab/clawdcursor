/**
 * The push-to-talk loop: hold the hotkey to record, release to transcribe, and the text goes to the agent as the next
 * message. One request runs at a time; a recording made meanwhile is queued. Escape while the hotkey is held, or saying
 * only "stop" or "cancel", aborts the running request. Nothing here touches a microphone, keyboard hook, model or agent
 * directly: they are handed in (engine.ts, agent.ts), which is what the tests replace.
 *
 * Audio stays in memory. It is written to disk only when `saveAudio` is given (--save-audio, for debugging).
 */
import * as fs from 'fs';
import * as path from 'path';
import type { VoiceAgent } from './agent';
import { SAMPLE_RATE, type Hook, type Mic, type Recognizer } from './engine';
import type { HotkeyEvent } from './hotkey';
import { ChunkSplitter } from './splitter';
import { wavBytes } from './wav';

export const MIN_SECONDS = 0.3;
export const MAX_SECONDS = 60;

/** "Stop." / "cancel" / "Cancel!" and nothing else: said alone, it aborts instead of being sent to the agent. */
export function isStopWord(text: string): boolean {
  return /^(stop|cancel)$/.test(text.toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, '').trim());
}

export interface SessionDeps {
  hook: Hook;
  newMic(): Mic;
  recognizer: Recognizer;
  agent: VoiceAgent;
  out(line: string): void;
  /** A directory to write each recording to as a WAV (debugging only); unset = no audio is ever written. */
  saveAudio?: string;
  now?(): Date;
  /** Milliseconds, for the timings printed (default Date.now). */
  clock?(): number;
  /** Written at each release (handoff.ts) and removed on shutdown. */
  handoff?: { stamp(at: number): void; clear(): void };
}

export class VoiceSession {
  private mic: Mic | null = null;
  private chunks: Float32Array[] = [];
  private samples = 0;
  private recording = false;
  private splitter = new ChunkSplitter();
  private texts: Promise<string>[] = [];            // the closed chunks of this recording, decoding in order
  private decoding: Promise<unknown> = Promise.resolve();   // one decode at a time, across recordings
  private chain: Promise<void> = Promise.resolve();   // transcriptions, one after another
  private queue: string[] = [];
  private running = false;
  private closed = false;
  private saved = 0;

  constructor(private readonly d: SessionDeps) {}

  start(): void { this.d.hook.start(ev => this.onKey(ev)); }

  onKey(ev: HotkeyEvent): void {
    if (this.closed) return;
    if (ev === 'down') this.beginRecording();
    else if (ev === 'up') this.endRecording();
    else if (ev === 'abandon') this.takeRecording();   // another key joined the chord: not for us, dropped silently
    else this.cancelByKey();
  }

  private beginRecording(): void {
    if (this.recording) return;
    this.recording = true;
    this.chunks = []; this.samples = 0;
    this.splitter = new ChunkSplitter(); this.texts = [];
    this.mic = this.d.newMic();
    this.d.out('Listening... (release to send)');
    try {
      this.mic.start(c => {
        if (!this.recording) return;
        const room = MAX_SECONDS * SAMPLE_RATE - this.samples;
        if (room <= 0) return;
        const part = c.length > room ? c.subarray(0, room) : c;
        this.chunks.push(part); this.samples += part.length;
        for (const chunk of this.splitter.feed(part)) this.decodeChunk(chunk);   // a pause: decode what came before it now
        if (this.samples >= MAX_SECONDS * SAMPLE_RATE) {
          this.d.out(`(${MAX_SECONDS} s limit reached: sending what was said)`);
          this.endRecording();
        }
      });
    } catch (e) {
      this.recording = false; this.mic = null;
      this.d.out(`Cannot open the microphone: ${(e as Error).message}`);
    }
  }

  /** Stop the microphone; the recording, if there is one, is returned. */
  private takeRecording(): Float32Array | null {
    if (!this.recording) return null;
    this.recording = false;
    this.mic?.stop(); this.mic = null;
    const all = new Float32Array(this.samples);
    let at = 0;
    for (const c of this.chunks) { all.set(c, at); at += c.length; }
    this.chunks = []; this.samples = 0;
    return all;
  }

  private endRecording(): void {
    const audio = this.takeRecording();
    if (!audio) return;
    if (audio.length < MIN_SECONDS * SAMPLE_RATE) { this.d.out('(too short, ignored)'); return; }
    this.d.out(`Heard ${(audio.length / SAMPLE_RATE).toFixed(1)} s, transcribing...`);
    this.save(audio);
    const released = this.clock();
    this.d.handoff?.stamp(released);   // the release is the person's own input: clawdcursor need not wait for it to go quiet
    const last = this.splitter.flush();
    if (last) this.decodeChunk(last);
    const texts = this.texts; this.texts = [];
    this.chain = this.chain.then(() => this.transcribe(texts, released));
  }

  private clock(): number { return (this.d.clock ?? Date.now)(); }

  /** Decode one chunk in the background, after the ones before it. A failure is kept in the promise, reported where the text is used. */
  private decodeChunk(chunk: Float32Array): void {
    const p = this.decoding.then(() => this.d.recognizer.transcribe(chunk));
    this.decoding = p.catch(() => undefined);
    p.catch(() => undefined);
    this.texts.push(p);
  }

  private async transcribe(texts: Promise<string>[], released: number): Promise<void> {
    if (this.closed) return;
    let text = '';
    try { text = (await Promise.all(texts)).map(t => t.trim()).filter(Boolean).join(' '); } catch (e) { this.d.out(`Could not transcribe: ${(e as Error).message}`); return; }
    if (this.closed) return;
    if (!text) { this.d.out('(no speech heard, ignored)'); return; }
    this.d.out(`You: ${text}  (${seconds(this.clock() - released)})`);
    if (isStopWord(text)) { this.abortAll('Stopped.'); return; }
    this.submit(text);
  }

  private submit(text: string): void {
    if (this.running) { this.queue.push(text); this.d.out('queued'); return; }
    void this.run(text);
  }

  private async run(first: string): Promise<void> {
    this.running = true;
    let next: string | undefined = first;
    while (next !== undefined && !this.closed) {
      const submitted = this.clock();
      const reply = await this.d.agent.send(next);
      if (this.closed) break;
      if (!reply.stopped) this.d.out(`${reply.ok ? 'Done' : 'Failed'} in ${seconds(this.clock() - submitted)}: ${lastLine(reply.text)}`);
      next = this.queue.shift();
    }
    this.running = false;
  }

  private cancelByKey(): void {
    this.takeRecording();   // what was being recorded is dropped, not sent
    this.abortAll('Cancelled (Escape).');
  }

  /** Kill the running request and drop what is queued: the next request starts a fresh agent. */
  private abortAll(message: string): void {
    const had = this.running || this.queue.length > 0;
    this.queue = [];
    if (this.running) this.d.agent.abort();
    this.d.out(had ? message : 'Nothing is running.');
  }

  private save(audio: Float32Array): void {
    if (!this.d.saveAudio) return;
    try {
      fs.mkdirSync(this.d.saveAudio, { recursive: true });
      const stamp = (this.d.now?.() ?? new Date()).toISOString().replace(/[:.]/g, '-');
      fs.writeFileSync(path.join(this.d.saveAudio, `voice-${stamp}-${++this.saved}.wav`), wavBytes(audio, SAMPLE_RATE));
    } catch (e) { this.d.out(`Could not save the audio: ${(e as Error).message}`); }
  }

  /** Release the keyboard hook and the microphone, and kill the agent process. */
  shutdown(): void {
    if (this.closed) return;
    this.closed = true;
    this.recording = false;
    this.mic?.stop(); this.mic = null;
    this.d.hook.stop();
    this.queue = [];
    this.d.agent.close();
    this.d.handoff?.clear();
  }
}

const seconds = (ms: number) => `${(Math.max(0, ms) / 1000).toFixed(1)} s`;

function lastLine(t: string): string {
  return t.split('\n').map(l => l.trim()).filter(Boolean).pop() ?? '(no reply)';
}
