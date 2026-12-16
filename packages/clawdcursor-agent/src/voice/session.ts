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
import { matchInstant, matchMedia, type InstantCommand } from './instant';
import { SCORE } from './certainty';
import { runInstant, type ToolCaller } from './instant-runner';
import { ChunkSplitter } from './splitter';
import { wavBytes } from './wav';

export const MIN_SECONDS = 0.3;
export const MAX_SECONDS = 60;
/** Audio kept from before the chord formed (the microphone opens at its first key), and how long that wait may last. */
export const PREROLL_SECONDS = 1;
export const ARM_TIMEOUT_MS = 1500;
/** The microphone stays open this long after the release, for a last syllable spoken as the keys come up. */
export const POSTROLL_MS = 250;
/** The note given to the agent about instant commands: the last few, and not longer than this. */
const MAX_INSTANT_NOTES = 3;
const MAX_INSTANT_CHARS = 400;

/** "Stop." / "cancel" / "Cancel!" and nothing else: said alone, it aborts instead of being sent to the agent. */
export function isStopWord(text: string): boolean {
  return /^(stop|cancel)$/.test(text.toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, '').trim());
}

export interface SessionDeps {
  hook: Hook;
  newMic(): Mic;
  recognizer: Recognizer;
  agent: VoiceAgent;
  /** The shared clawdcursor server for instant commands (instant.ts); unset = every request goes to the agent. */
  instant?: ToolCaller;
  /** Media keys (instant.ts matchMedia): run at once, even while the agent works, outside the certainty record. */
  media?: ToolCaller;
  /** The bridge's record of the steps taken (certainty.ts): reset before each request, read after it. */
  certainty?: { reset(): void; describe(): string };
  out(line: string): void;
  /** A directory to write each recording to as a WAV (debugging only); unset = no audio is ever written. */
  saveAudio?: string;
  now?(): Date;
  /** Milliseconds, for the timings printed (default Date.now). */
  clock?(): number;
  /** Written at each release (handoff.ts) and removed on shutdown. */
  handoff?: { stamp(at: number): void; clear(): void };
  /** Overrides, for tests. */
  postRollMs?: number;
  armTimeoutMs?: number;
}

export class VoiceSession {
  private mic: Mic | null = null;
  private chunks: Float32Array[] = [];
  private samples = 0;
  private recording = false;
  private armed = false;                              // the microphone is open for a chord that has not formed yet
  private preroll: Float32Array[] = [];
  private prerollSamples = 0;
  private armTimer: ReturnType<typeof setTimeout> | null = null;
  private postTimer: ReturnType<typeof setTimeout> | null = null;
  private releasing: (() => void) | null = null;       // a release waiting out its post-roll
  private splitter = new ChunkSplitter();
  private texts: Promise<string>[] = [];            // the closed chunks of this recording, decoding in order
  private decoding: Promise<unknown> = Promise.resolve();   // one decode at a time, across recordings
  private chain: Promise<void> = Promise.resolve();   // transcriptions, one after another
  private queue: string[] = [];
  private running = false;
  private closed = false;
  private saved = 0;
  private instantLog: string[] = [];                 // what instant commands did since the agent's last turn
  private inflight = 0;                               // recordings released and not yet transcribed

  constructor(private readonly d: SessionDeps) {}

  /** Something said is on its way (being recorded, transcribed or queued): it would be lost if realtime stopped now. */
  busy(): boolean { return this.recording || this.inflight > 0 || this.queue.length > 0; }

  start(): void { this.d.hook.start(ev => this.onKey(ev)); }

  onKey(ev: HotkeyEvent): void {
    if (this.closed) return;
    if (ev === 'arm') this.arm();
    else if (ev === 'disarm') this.disarm();
    else if (ev === 'down') this.beginRecording();
    else if (ev === 'up') this.release();
    else if (ev === 'abandon') this.takeRecording();   // another key joined the chord: not for us, dropped silently
    else this.cancelByKey();
  }

  /** The first key of the chord is down: open the microphone now and keep the last second, so the start is not lost to the wait. */
  private arm(): void {
    this.finishRelease();   // a release still in its post-roll gives the microphone up first
    if (this.recording || this.armed) return;
    this.preroll = []; this.prerollSamples = 0;
    if (!this.openMic()) return;
    this.armed = true;
    this.armTimer = setTimeout(() => this.disarm(), this.d.armTimeoutMs ?? ARM_TIMEOUT_MS);
  }

  /** The chord did not form: close the microphone and forget what it heard. */
  private disarm(): void {
    if (!this.armed) return;
    this.armed = false;
    this.clearArmTimer();
    this.mic?.stop(); this.mic = null;
    this.preroll = []; this.prerollSamples = 0;
  }

  private clearArmTimer(): void { if (this.armTimer) { clearTimeout(this.armTimer); this.armTimer = null; } }

  /** Start the microphone; false (and a message) when it cannot be opened. */
  private openMic(): boolean {
    const mic = this.d.newMic();
    try {
      mic.start(c => this.onAudio(c));
      this.mic = mic;
      return true;
    } catch (e) {
      this.d.out(`Cannot open the microphone: ${(e as Error).message}`);
      return false;
    }
  }

  private onAudio(c: Float32Array): void {
    if (this.armed) {   // before the chord: only the last PREROLL_SECONDS are kept
      this.preroll.push(c); this.prerollSamples += c.length;
      while (this.preroll.length > 1 && this.prerollSamples - this.preroll[0].length >= PREROLL_SECONDS * SAMPLE_RATE) this.prerollSamples -= this.preroll.shift()!.length;
      return;
    }
    if (!this.recording) return;
    this.append(c);
  }

  private append(c: Float32Array): void {
    const room = MAX_SECONDS * SAMPLE_RATE - this.samples;
    if (room <= 0) return;
    const part = c.length > room ? c.subarray(0, room) : c;
    this.chunks.push(part); this.samples += part.length;
    for (const chunk of this.splitter.feed(part)) this.decodeChunk(chunk);   // a pause: decode what came before it now
    if (this.samples >= MAX_SECONDS * SAMPLE_RATE && !this.releasing) {
      this.d.out(`(${MAX_SECONDS} s limit reached: sending what was said)`);
      this.endRecording();
    }
  }

  private beginRecording(): void {
    if (this.recording) return;
    this.finishRelease();
    this.chunks = []; this.samples = 0;
    this.splitter = new ChunkSplitter(); this.texts = [];
    const lead = this.armed ? this.preroll : null;
    if (this.armed) { this.armed = false; this.clearArmTimer(); this.preroll = []; this.prerollSamples = 0; }
    else if (!this.openMic()) return;
    this.recording = true;
    this.d.out('Listening... (release to send)');
    for (const c of lead ?? []) this.append(c);   // what was heard between the first key and the chord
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

  /** The key came up: stamp the release now, keep recording for the post-roll, then send. */
  private release(): void {
    if (!this.recording || this.releasing) return;
    const released = this.clock();
    // The release is the person's own input: clawdcursor need not wait for it to go quiet. Stamped now, not after the post-roll.
    const stamped = this.samples >= MIN_SECONDS * SAMPLE_RATE;
    if (stamped) this.d.handoff?.stamp(released);
    const wait = this.d.postRollMs ?? POSTROLL_MS;
    if (wait <= 0) { this.endRecording(released, stamped); return; }
    const done = () => { this.releasing = null; if (this.postTimer) { clearTimeout(this.postTimer); this.postTimer = null; } this.endRecording(released, stamped); };
    this.releasing = done;
    this.postTimer = setTimeout(done, wait);
  }

  /** A release waiting out its post-roll ends now (the person is already talking again). */
  private finishRelease(): void { this.releasing?.(); }

  private endRecording(released: number = this.clock(), stamped = false): void {
    const audio = this.takeRecording();
    if (!audio) return;
    if (audio.length < MIN_SECONDS * SAMPLE_RATE) { this.d.out('(too short, ignored)'); return; }
    if (!stamped) this.d.handoff?.stamp(released);
    this.d.out(`Heard ${(audio.length / SAMPLE_RATE).toFixed(1)} s, transcribing...`);
    this.save(audio);
    const last = this.splitter.flush();
    if (last) this.decodeChunk(last);
    const texts = this.texts; this.texts = [];
    this.inflight++;
    this.chain = this.chain.then(() => this.transcribe(texts, released)).finally(() => { this.inflight--; });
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
    const media = this.d.media ? matchMedia(text) : null;
    if (media) {
      void this.runMedia(media).then(why => { if (why !== null && !this.closed) this.enqueue(`${text}\n\n${TRIED_DIRECTLY}`); });
      return;
    }
    this.enqueue(text);
  }

  private enqueue(text: string): void {
    if (this.running) { this.queue.push(text); this.d.out('queued'); return; }
    void this.run(text);
  }

  /** Not queued and not an agent turn: the key is pressed now (the release was already stamped as the person's own input). */
  /** null when it was done; otherwise why not (the request then goes to the agent). */
  private async runMedia(cmd: InstantCommand): Promise<string | null> {
    const started = this.clock();
    const r = await runInstant(cmd, this.d.media!);
    if (this.closed) return null;
    if (r.ok) { this.d.out(`Done in ${seconds(this.clock() - started)} (instant, certainty ${SCORE.unverified}%): ${r.text}`); return null; }
    const why = lastLine(r.text);
    this.d.out(`Instant command failed (${why}); passing it to the agent.`);
    return why;
  }

  private async run(first: string): Promise<void> {
    this.running = true;
    let next: string | undefined = first;
    while (next !== undefined && !this.closed) {
      const submitted = this.clock();
      const direct = await this.tryInstant(next);
      if (direct === 'done') { next = this.queue.shift(); continue; }
      this.d.certainty?.reset();
      const reply = await this.d.agent.send(this.withInstantContext(direct ?? next));
      if (this.closed) break;
      if (!reply.stopped) this.d.out(`${reply.ok ? 'Done' : 'Failed'} in ${seconds(this.clock() - submitted)}${reply.ok && this.sure() ? ` (${this.sure()})` : ''}: ${wholeReply(reply.text)}`);
      next = this.queue.shift();
    }
    this.running = false;
  }

  /**
   * What the agent has not been told: a line for each instant command, from the matcher's own words (the command and the app or
   * site the person named). Nothing from clawdcursor's result goes in: a window title is screen text, and in the user message it
   * would pass for the person's words. The agent can read the window itself, through the tools, where core marks it untrusted.
   */
  private noteInstant(done: string): void {
    this.instantLog.push(done.replace(/\.$/, '').replace(/^./, c => c.toLowerCase()));
    if (this.instantLog.length > MAX_INSTANT_NOTES) this.instantLog.shift();
  }

  /** The request with what was done directly since the last agent turn in front of it (then forgotten): the agent has no other way to know. */
  private withInstantContext(text: string): string {
    if (!this.instantLog.length) return text;
    const line = `(Since your last turn, done directly: ${this.instantLog.join('; ')}.)`.slice(0, MAX_INSTANT_CHARS);
    this.instantLog = [];
    return `${line}\n\n${text}`;
  }

  /** 'done' when an instant command handled the request; otherwise the text for the agent (changed after a refusal), or null. */
  private async tryInstant(text: string): Promise<'done' | string | null> {
    const cmd = this.d.instant ? matchInstant(text) : null;
    if (!cmd || !this.d.instant) return null;
    const started = this.clock();
    this.d.certainty?.reset();
    const r = await runInstant(cmd, this.d.instant);
    if (this.closed) return 'done';
    if (r.ok) { this.noteInstant(cmd.done); this.d.out(`Done in ${seconds(this.clock() - started)} (instant${this.sure() ? `, ${this.sure()}` : ''}): ${r.text}`); return 'done'; }
    const why = lastLine(r.text);
    this.d.out(`Instant command failed (${why}); passing it to the agent.`);
    return `${text}\n\n${TRIED_DIRECTLY}`;
  }

  /** What the bridge's record of the steps says (certainty.ts), not the agent's words: '' when nothing was done. */
  private sure(): string { return this.d.certainty?.describe() ?? ''; }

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
    this.recording = false; this.armed = false; this.releasing = null;
    this.clearArmTimer();
    if (this.postTimer) { clearTimeout(this.postTimer); this.postTimer = null; }
    this.mic?.stop(); this.mic = null;
    this.d.hook.stop();
    this.queue = [];
    this.d.agent.close();
    this.d.handoff?.clear();
  }
}

/** What the agent is told when a direct attempt failed. The reason stays in the terminal: tool text can hold a window title, which is screen text. */
const TRIED_DIRECTLY = "(Tried directly first; it didn't go through. Do it yourself.)";

const seconds = (ms: number) => `${(Math.max(0, ms) / 1000).toFixed(1)} s`;

/** The whole final reply on one line (newlines become spaces), cut at MAX_REPLY_CHARS: the result is usually the first sentence, not the last line. */
export const MAX_REPLY_CHARS = 300;
export function wholeReply(t: string): string {
  const one = t.split('\n').map(l => l.trim()).filter(Boolean).join(' ');
  if (!one) return '(no reply)';
  return one.length > MAX_REPLY_CHARS ? `${one.slice(0, MAX_REPLY_CHARS - 1).trimEnd()}…` : one;
}

function lastLine(t: string): string {
  return t.split('\n').map(l => l.trim()).filter(Boolean).pop() ?? '(no reply)';
}
