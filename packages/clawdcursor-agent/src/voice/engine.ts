/**
 * The three native pieces behind small interfaces, loaded from ~/.clawdcursor/voice/deps (setup.ts installs them):
 * the microphone (decibri), the global keyboard hook (uiohook-napi) and the offline recognizer (sherpa-onnx-node:
 * Parakeet). Everything above this file sees only the interfaces, so it is tested with fakes.
 */
import * as fs from 'fs';
import { createRequire } from 'module';
import * as os from 'os';
import * as path from 'path';
import { HotkeyTracker, parseHotkey, type HotkeyEvent, type KeyMap } from './hotkey';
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
export interface Hook { start(onEvent: (ev: HotkeyEvent) => void): void; stop(): void }
/** 16 kHz mono samples -> the text spoken in them; '' when the voice detector finds no speech. */
export interface Recognizer {
  transcribe(samples: Float32Array): Promise<string>;
  /** The same, for the wake check only: the word "realtime" is boosted (as a hotword, on this stream alone), so it is written as one word. Absent: as transcribe. */
  transcribeWake?(samples: Float32Array): Promise<string>;
}

/** What is loaded from the packages (only what is used). */
interface DecibriModule { Microphone: new (o: Record<string, unknown>) => MicStream }
interface MicStream { on(ev: string, fn: (...a: any[]) => void): unknown; stop(): void }
interface UiohookModule { uIOhook: { on(ev: string, fn: (e: any) => void): unknown; removeAllListeners(ev?: string): unknown; start(): void; stop(): void; keyTap(key: number, modifiers?: number[]): void }; UiohookKey: KeyMap }
interface SherpaModule {
  OfflineRecognizer: (new (c: unknown) => SherpaRecognizer) & {
    /** Loads the model on the native thread pool, without blocking the event loop (sherpa-onnx-node 2.0.4: non-streaming-asr.js). */
    createAsync?(c: unknown): Promise<SherpaRecognizer>;
  };
}
interface SherpaRecognizer { createStream(hotwords?: string): { acceptWaveform(w: { sampleRate: number; samples: Float32Array }): void }; decodeAsync(s: unknown): Promise<{ text: string }> }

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

export function createMicFactory(req: Requirer): () => Mic {
  const { Microphone } = req('decibri') as DecibriModule;
  return () => {
    let stream: MicStream | null = null;
    let stopped = false;
    const mic: Mic = {
      start(onChunk) {
        stream = new Microphone({ sampleRate: SAMPLE_RATE, channels: 1, dtype: 'float32' });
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

export function createHook(req: Requirer, hotkeySpec: string, platform: string = process.platform): Hook {
  const { uIOhook, UiohookKey } = req('uiohook-napi') as UiohookModule;
  const hotkey = parseHotkey(hotkeySpec);
  const tracker = new HotkeyTracker(hotkey, UiohookKey);
  // Nothing is injected while the chord is held: Ctrl+Win+F24 is Windows 11's touchpad on/off shortcut, so a masking tap
  // of F24 turned the touchpad off and on with every press.
  return {
    start(onEvent) {
      uIOhook.on('keydown', e => { const r = tracker.keydown(e); if (r) onEvent(r); });
      uIOhook.on('keyup', e => { const r = tracker.keyup(e); if (r) onEvent(r); });
      uIOhook.start();
    },
    stop() { try { uIOhook.stop(); } catch { /* not started */ } uIOhook.removeAllListeners(); },
  };
}

/**
 * Parakeet over the whole recording. Holding the hotkey already marks where speech starts and stops, so no voice detector
 * runs first (the one that did cut good speech to nothing in the first live test). Silence comes back as ''.
 */
/**
 * Decoder threads: ONE, unless CLAWD_VOICE_THREADS says 2 to 4. ONNX Runtime's extra threads spin-wait between operations, and
 * realtime decodes while dormant (the wake word): on a 22-core PC, 2.5 s of audio cost 0.47 s of CPU on one thread and 3.0 s on
 * four (which was 0.34 s on the clock instead of 0.49 s). The wake word would keep a core busy for a gain of 0.15 s in a decode.
 */
export function recognizerThreads(cores: number = os.availableParallelism(), env: NodeJS.ProcessEnv = process.env): number {
  const asked = Number(env.CLAWD_VOICE_THREADS);
  return Number.isInteger(asked) && asked >= 1 ? Math.min(asked, 4, Math.max(1, cores - 1)) : 1;
}

/** The wake word: "realtime" as a hotword, scored this high (1.5 or less changed nothing; 3 made 12 of 14 synthesized variants come out as one word). */
export const WAKE_HOTWORDS = 'realtime :3';

/**
 * Load the speech model without blocking the event loop (the hotkey, the microphone and the pill stay live while it loads).
 * Falls back to the blocking constructor, after yielding a tick so that what is already queued runs first, for a build
 * of sherpa-onnx-node that has no createAsync.
 */
export async function createRecognizer(req: Requirer, m: ModelPaths, threads: number = recognizerThreads()): Promise<Recognizer> {
  const sherpa = req('sherpa-onnx-node') as SherpaModule;
  // Beam search (needed for hotwords) costs about 15-25% over greedy per decode; the hotword is given to the wake check's stream alone.
  const bpeVocab = path.join(path.dirname(m.tokens), 'bpe.vocab');
  const beam = fs.existsSync(bpeVocab);
  const config = {
    featConfig: { sampleRate: SAMPLE_RATE, featureDim: 80 },
    modelConfig: {
      transducer: { encoder: m.encoder, decoder: m.decoder, joiner: m.joiner },
      tokens: m.tokens, numThreads: threads, provider: 'cpu', debug: 0, modelType: 'nemo_transducer',
      ...(beam ? { modelingUnit: 'bpe', bpeVocab } : {}),
    },
    ...(beam ? { decodingMethod: 'modified_beam_search', maxActivePaths: 4 } : {}),
  };
  let recognizer: SherpaRecognizer;
  if (sherpa.OfflineRecognizer.createAsync) recognizer = await sherpa.OfflineRecognizer.createAsync(config);
  else { await new Promise(r => setImmediate(r)); recognizer = new sherpa.OfflineRecognizer(config); }
  const run = async (samples: Float32Array, hotwords?: string): Promise<string> => {
    if (!samples.length) return '';
    const stream = hotwords ? recognizer.createStream(hotwords) : recognizer.createStream();
    stream.acceptWaveform({ sampleRate: SAMPLE_RATE, samples });
    const r = await recognizer.decodeAsync(stream);
    return (r.text ?? '').trim();
  };
  return { transcribe: samples => run(samples), transcribeWake: samples => run(samples, beam ? WAKE_HOTWORDS : undefined) };
}
