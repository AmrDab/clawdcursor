/**
 * The three native pieces behind small interfaces, loaded from ~/.clawdcursor/voice/deps (setup.ts installs them):
 * the microphone (decibri), the global keyboard hook (uiohook-napi; a Swift key watcher on macOS) and the offline recognizer (sherpa-onnx-node:
 * Parakeet). Everything above this file sees only the interfaces, so it is tested with fakes.
 */
import { createRequire } from 'module';
import * as os from 'os';
import * as path from 'path';
import { ChordCapture, HotkeyTracker, parseHotkey, type HotkeyEvent, type KeyMap } from './hotkey';
import { createMacKeySource, type KeySource, type MacKeyDeps } from './mac-keys';
import type { ModelPaths } from './models';
import { depsDir } from './setup';

export const SAMPLE_RATE = 16000;

/** One recording: start() delivers 16 kHz mono float samples until stop(). */
export interface Mic {
  start(onChunk: (samples: Float32Array) => void): void;
  stop(): void;
  /** Set by the caller: the stream died (an error, or it ended) without stop() being called: unplugged, or taken by another app. */
  onLost?: (why: string) => void;
}
export interface Hook {
  start(onEvent: (ev: HotkeyEvent) => void): void; stop(): void;
  /** Use another chord from now on (throws, and keeps the old one, when it is not one). */
  rebind?(spec: string): void;
  /** The next chord pressed is reported (as the keys read by parseHotkey), or null for Escape; nothing else is reported meanwhile. Returns the way to give up. */
  capture?(done: (spec: string | null) => void): () => void;
}
/** An input device, as decibri lists them. */
export interface MicDevice { index: number; name: string; isDefault: boolean }
/** 16 kHz mono samples -> the text spoken in them; '' when the voice detector finds no speech. */
export interface Recognizer { transcribe(samples: Float32Array): Promise<string> }

/** What is loaded from the packages (only what is used). */
interface DecibriModule { Microphone: (new (o: Record<string, unknown>) => MicStream) & { devices?(): MicDevice[] } }
interface MicStream { on(ev: string, fn: (...a: any[]) => void): unknown; stop(): void }
interface UiohookModule { uIOhook: { on(ev: string, fn: (e: any) => void): unknown; removeAllListeners(ev?: string): unknown; start(): void; stop(): void; keyTap(key: number, modifiers?: number[]): void }; UiohookKey: KeyMap }
interface SherpaModule {
  OfflineRecognizer: (new (c: unknown) => SherpaRecognizer) & {
    /** Loads the model on the native thread pool, without blocking the event loop (sherpa-onnx-node 2.0.4: non-streaming-asr.js). */
    createAsync?(c: unknown): Promise<SherpaRecognizer>;
  };
}
interface SherpaRecognizer { createStream(): { acceptWaveform(w: { sampleRate: number; samples: Float32Array }): void }; decodeAsync(s: unknown): Promise<{ text: string }> }

export type Requirer = (id: string) => unknown;
export function depsRequire(dataDir: string): Requirer {
  return createRequire(path.join(depsDir(dataDir), 'noop.js'));
}

/** Float32 little-endian bytes (decibri's dtype 'float32') -> samples. Copies: a Buffer may sit at an odd offset in a shared pool. */
export function floatsOf(chunk: Buffer | Uint8Array): Float32Array {
  const out = new Float32Array(Math.floor(chunk.length / 4));
  const view = new DataView(chunk.buffer, chunk.byteOffset, out.length * 4);
  for (let i = 0; i < out.length; i++) out[i] = view.getFloat32(i * 4, true);
  return out;
}

/** The input devices, empty when they cannot be listed. */
export function createMicList(req: Requirer): () => MicDevice[] {
  const { Microphone } = req('decibri') as DecibriModule;
  return () => { try { return (Microphone.devices?.() ?? []).map(d => ({ index: d.index, name: String(d.name), isDefault: d.isDefault === true })); } catch { return []; } };
}

export function createMicFactory(req: Requirer): (device?: number) => Mic {
  const { Microphone } = req('decibri') as DecibriModule;
  return (device?: number) => {
    let stream: MicStream | null = null;
    let stopped = false;
    const mic: Mic = {
      start(onChunk) {
        stream = new Microphone({ sampleRate: SAMPLE_RATE, channels: 1, dtype: 'float32', ...(device !== undefined ? { device } : {}) });
        const mine = stream;
        const lost = (why: string) => { if (stopped || stream !== mine) return; stream = null; mic.onLost?.(why); };
        stream.on('data', (b: Buffer) => onChunk(floatsOf(b)));
        stream.on('error', (e: Error) => { process.stderr.write(`microphone: ${e.message}\n`); lost(e.message); });
        stream.on('end', () => lost('the microphone stream ended'));
        stream.on('close', () => lost('the microphone stream closed'));
      },
      stop() { stopped = true; try { stream?.stop(); } catch { /* already stopped */ } stream = null; },
    };
    return mic;
  };
}

/** The global key events behind a Hook: uiohook on Windows and Linux, the Swift watcher (mac-keys.ts) on macOS. */
function uiohookSource(uIOhook: UiohookModule['uIOhook']): KeySource {
  return {
    start(down, up) { uIOhook.on('keydown', down); uIOhook.on('keyup', up); uIOhook.start(); },
    stop() { try { uIOhook.stop(); } catch { /* not started */ } uIOhook.removeAllListeners(); },
  };
}

export function createHook(req: Requirer, hotkeySpec: string, platform: string = process.platform, mac: MacKeyDeps = {}): Hook {
  const { uIOhook, UiohookKey } = req('uiohook-napi') as UiohookModule;
  // On macOS uiohook is only the key-name table: its hook never starts (it deadlocks there; see mac-keys.ts).
  const source = platform === 'darwin' ? createMacKeySource(UiohookKey, mac) : uiohookSource(uIOhook);
  const hotkey = parseHotkey(hotkeySpec);
  let tracker = new HotkeyTracker(hotkey, UiohookKey);
  let capturing: { chord: ChordCapture; done: (spec: string | null) => void } | null = null;
  // The Swift watcher reports only these keys by code (besides modifiers and Escape): the hotkey's main key.
  const watch = (h: ReturnType<typeof parseHotkey>) => source.setWatched?.(h.key ? [h.key] : []);
  watch(hotkey);
  const finish = (spec: string | null) => { const c = capturing; capturing = null; source.setCapture?.(false); c?.done(spec); };
  // Nothing is injected while the chord is held: Ctrl+Win+F24 is Windows 11's touchpad on/off shortcut, so a masking tap
  // of F24 turned the touchpad off and on with every press.
  return {
    start(onEvent) {
      source.start(e => {
        if (capturing) { if (capturing.chord.keydown(e) === 'cancel') finish(null); return; }
        const r = tracker.keydown(e); if (r) onEvent(r);
      }, e => {
        if (capturing) { const spec = capturing.chord.keyup(); if (spec !== null) finish(spec); return; }
        const r = tracker.keyup(e); if (r) onEvent(r);
      });
    },
    rebind(spec) { const h = parseHotkey(spec); tracker = new HotkeyTracker(h, UiohookKey); watch(h); },
    capture(done) {
      capturing = { chord: new ChordCapture(UiohookKey), done };
      source.setCapture?.(true);
      return () => { capturing = null; source.setCapture?.(false); };
    },
    stop() { source.stop(); },
  };
}

/**
 * Parakeet over the whole recording. Holding the hotkey already marks where speech starts and stops, so no voice detector
 * runs first (the one that did cut good speech to nothing in the first live test). Silence comes back as ''.
 */
/**
 * Decoder threads: TWO by default (CLAWD_VOICE_THREADS sets 1 to 4). ONNX Runtime's extra threads spin-wait between operations,
 * and realtime decodes while dormant (the wake word), so more threads cost far more CPU than they save time: measured on a
 * 22-core PC, a 8 s command took 2.3 s on one thread and 1.1 s on two or four, and the guarded wake check used about 12% of a
 * core on one thread, 26% on two, 67% on four. Two is the fast-replies choice (the owner's). Greedy decoding always: hotwords
 * (beam search) were measured and are not worth the cost.
 */
export function recognizerThreads(cores: number = os.availableParallelism(), env: NodeJS.ProcessEnv = process.env): number {
  const asked = Number(env.CLAWD_VOICE_THREADS);
  return Number.isInteger(asked) && asked >= 1 ? Math.min(asked, 4, Math.max(1, cores - 1)) : Math.min(2, Math.max(1, cores - 1));
}


/**
 * Load the speech model without blocking the event loop (the hotkey, the microphone and the pill stay live while it loads).
 * Falls back to the blocking constructor, after yielding a tick so that what is already queued runs first, for a build
 * of sherpa-onnx-node that has no createAsync.
 */
export async function createRecognizer(req: Requirer, m: ModelPaths, threads: number = recognizerThreads()): Promise<Recognizer> {
  const sherpa = req('sherpa-onnx-node') as SherpaModule;
  const config = {
    featConfig: { sampleRate: SAMPLE_RATE, featureDim: 80 },
    modelConfig: {
      transducer: { encoder: m.encoder, decoder: m.decoder, joiner: m.joiner },
      tokens: m.tokens, numThreads: threads, provider: 'cpu', debug: 0, modelType: 'nemo_transducer',
    },
  };
  let recognizer: SherpaRecognizer;
  if (sherpa.OfflineRecognizer.createAsync) recognizer = await sherpa.OfflineRecognizer.createAsync(config);
  else { await new Promise(r => setImmediate(r)); recognizer = new sherpa.OfflineRecognizer(config); }
  return {
    async transcribe(samples) {
      if (!samples.length) return '';
      const stream = recognizer.createStream();
      stream.acceptWaveform({ sampleRate: SAMPLE_RATE, samples });
      const r = await recognizer.decodeAsync(stream);
      return (r.text ?? '').trim();
    },
  };
}
