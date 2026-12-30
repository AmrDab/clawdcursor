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
import { ROTATE_AFTER_MS, type VoiceAgent } from './agent';
import { SAMPLE_RATE, type Hook, type Mic, type MicDevice, type Recognizer } from './engine';
import { checkHotkey } from './hotkey-cmd';
import type { ModelChoice } from '../detect';
import { AGENT_NAMES, buildMenu, CLAUDE_ALIASES, modelText, type AgentAvail, type SpeechOption } from './menu';
import type { RealtimeConfig } from './config';
import type { HotkeyEvent } from './hotkey';
import { describeAnswer, goesAhead, isInstruction, isLoneWord, isYesNo, leadOpen, matchCard, matchWake, maybeYes, onlyFiller, plainYes, seemsIncomplete, startsMedia, stripWake, whileRunning } from './gate';
import { afterReaction, matchInstant, matchMedia, type InstantCommand } from './instant';
import type { CardAnswer, CardInfo, Link, PillState } from './link';
import { FIELD_NAME, isCorrection, troubleOf, type CallRec, type RunRecord } from './learn';
import { REPORT_DETAIL, REPORT_QUESTION } from './report';
import { Thread } from './thread';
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
/** A press of the hotkey shorter than this is a tap: it starts or pauses hands-free listening. */
export const TAP_MS = 300;
/** Hands-free: nothing said to realtime for this long, and it goes dormant. Counted from the wake, the last answer or the last
 *  card; 20 s had people saying "hey realtime" again while still thinking of the next request (owner, 2026-12-17). */
export const IDLE_MS = 45_000;
/** Dormant: the first this much of each utterance is what is checked for the wake phrase ("hey realtime" takes about a second). */
export const WAKE_HEAD_SECONDS = 2;
/** ... at most one such check this often, only for speech that follows this much quiet (a call starts after a pause; running talk does not), and only for speech of MIN_UTTERANCE_SECONDS or more. */
export const WAKE_MIN_GAP_MS = 3000;
export const WAKE_QUIET_MS = 400;
/** An instant command refused because the person was using the computer is tried once more after this long. */
export const INSTANT_RETRY_MS = 1500;
const USER_BUSY = /USER_ACTIVE|the user is using the computer/i;
/** One agent turn may take this long; then it is stopped and the person is told. */
export const TURN_MAX_MS = 10 * 60_000;
/** ...and a short remark within this long of the last answer may be about it. */
export const FOLLOW_MS = 20_000;
/** A short hands-free request (this many words or fewer) waits this long for the rest of a sentence the person paused in, before it is sent. */
export const JOIN_MS = 1200;
export const JOIN_WORDS = 4;
/** How long hands-free text that stops mid-sentence ("open the") waits for the rest, whatever its length. */
export const INCOMPLETE_MS = 3000;
/** What counts as speech in hands-free (RMS of a mic chunk), how long a silence ends an utterance, and the shortest utterance worth decoding. */
export const SPEECH_RMS = 0.015;
export const UTTERANCE_END_MS = 900;
export const MIN_UTTERANCE_SECONDS = 0.4;
export const MAX_UTTERANCE_SECONDS = 30;
const HF_PREROLL_SECONDS = 0.3;
/**
 * The start of a hands-free utterance is decoded before it ends, to act on it sooner: once it is this long, and once more at
 * the second length when the first looked like the start of "open ...". While a request runs it is also decoded at the first
 * pause this long (a third of the pause that ends an utterance), so that "stop" or "hey realtime" lands without the full wait.
 */
export const EARLY_SECONDS = [1.5, 2.5];
export const EARLY_PAUSE_MS = 300;
/** Speech that stops a running request with a new instruction must be at least this long and this loud (mean RMS of its loud chunks): more than it takes to be heard at all. */
export const INTERRUPT_MIN_SECONDS = 0.5;
export const INTERRUPT_RMS = 2 * SPEECH_RMS;
/** A spoken answer to a card must be as loud as that (said at the mic, not across the room) for at least this long: a one-word answer ("fifteen") is shorter than an instruction. */
export const ANSWER_MIN_SECONDS = 0.2;
/** A free answer to a card (its text box, or words that name none of its options) is sent this long after the person stops talking; what they say within it is added. */
export const CARD_GRACE_MS = 1500;
/** ...and while they speak, the card's text box shows what has been heard so far, decoded again each time this much more has been said. */
export const CARD_PARTIAL_SECONDS = 1.5;
/** Asked on the card, in place of sending, when the words may hold a yes that was not meant for it (gate.ts maybeYes). */
export const WAS_THAT_A_YES = 'Was that a yes? Say "yes" or "no".';
/** An answer still being said or decoded holds the send back, for at most this long. */
const CARD_SPEECH_WAIT_MS = 8000;
const LEVEL_EVERY_MS = 100;
/** The note given to the agent about instant commands: the last few, and not longer than this. */
const MAX_INSTANT_NOTES = 3;
const MAX_INSTANT_CHARS = 400;
/** The note given to the agent about runs that did not finish (recapLine): the last few, their distinct calls, and (with more than one run) not longer than this. */
const MAX_CUT_RUNS = 3;
const MAX_CUT_CALLS = 8;
const MAX_CUT_REQUEST_CHARS = 200;
const MAX_CUT_CHARS = 900;

/**
 * "Stop." / "cancel" / "Cancel!" and nothing else: said alone, it aborts instead of being sent to the agent. While a request
 * is running (`working`) so do "wait" and "hold on", any of them said twice or with "it", "that", "now" or "a second" ("stop
 * it", "wait wait", "hold on a second"); with nothing running those are words like any other ("wait, ..." starts a sentence).
 */
export function isStopWord(text: string, working = false): boolean {
  const t = text.toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, '').replace(/\s+/g, ' ').trim();
  if (/^(stop|cancel)$/.test(t)) return true;
  return working && /^(?:(?:stop|cancel|wait|hold on)(?: (?:it|that|this|everything|now|please|a (?:second|sec|minute|moment)))?(?: |$))+$/.test(t);
}

/** What is known about a hands-free utterance besides its text: what its early decode already did, and whether it was long and loud enough to interrupt. */
interface Said { opened?: EarlyOpen; stopped?: boolean; barged?: boolean; sure?: boolean; /** Loud enough, for long enough, to answer a card's text box (ANSWER_MIN_SECONDS). */ near?: boolean; /** When the person began to say it. */ startedAt?: number }
/** An open, switch-to or go-to command run from the start of a sentence while the rest was still being said. */
interface EarlyOpen { call: string; ok: Promise<boolean> }
interface SigningIn { agent: 'claude' | 'codex'; stop: AbortController; cancelled?: boolean }
interface Queued { text: string; hf: boolean; opened?: EarlyOpen }
type HeardCtx = { woke: boolean; addressed: boolean; said?: Said };

/** What the pill's right-click menu changes and reads outside the session (run.ts). */
export interface MenuDeps {
  agent: 'claude' | 'codex';
  model?: string;
  avail: { claude: AgentAvail; codex: AgentAvail };
  /** The models Codex offers, filled in once it has said; `changed` is set by the session. */
  codexModels?: { list: ModelChoice[]; changed?: () => void };
  /** Ask the CLIs again; never waited for by a request. */
  detect?(): Promise<{ claude: AgentAvail; codex: AgentAvail }>;
  /** Use this agent and model from the next request, in a fresh conversation. False when it cannot be. */
  switchAgent(agent: 'claude' | 'codex', model?: string): boolean;
  /** Sign in to that agent with its own sign-in, in the person's browser; whether it can be used afterwards. An abort ends it. */
  signIn?(agent: 'claude' | 'codex', signal: AbortSignal): Promise<AgentAvail>;
  /** Merge into realtime.json. */
  save(patch: Partial<RealtimeConfig>): void;
  /** The person quits realtime (as Ctrl+C does). */
  quit(): void;
  /** The wake word is wanted (the saved choice), and the microphone chosen by name. */
  wake: boolean;
  mic?: string;
  /** The speech models (models.ts), most accurate first, and the one in use. Unset: no such section in the menu. */
  speech?: {
    /** The model in use now (it may change by itself: the faster one when the default is too slow). */
    readonly current: string;
    /** What is happening to the speech model on its own ("Downloading speech model 45%"), or null. */
    busy?(): string | null;
    /** Set by the session: called when `current` or `busy` changed. */
    changed?: () => void;
    models: { id: string; label: string; hint: string; size: number }[];
    /** The ids in place now. */
    installed(): string[];
    /** Load that model and use it from the next decode on (never in the middle of one); the wake-word check for it comes back with it. */
    switchTo(id: string): Promise<{ wake?: Promise<boolean> }>;
    /** Download it, checked against its published hash, and put it in place. Throws a plain sentence. */
    download(id: string, onProgress: (pct: number) => void): Promise<void>;
  };
}

/** The menu's lists are looked up again after this long (a device plugged in, a CLI installed). */
export const MENU_REFRESH_MS = 5 * 60_000;
export const MICS_REFRESH_MS = 30_000;
/** A sign-in nobody finishes in the browser is ended after this long. */
export const SIGN_IN_MS = 5 * 60_000;
/** Pressing the new hotkey: given up after this long. */
export const HOTKEY_CAPTURE_MS = 15_000;

export interface SessionDeps {
  hook: Hook;
  newMic(device?: number): Mic;
  /** The input devices (decibri), for the menu and for choosing the microphone by name. */
  mics?(): MicDevice[];
  /** The right-click menu on the pill (menu.ts); unset: none is sent. */
  menu?: MenuDeps;
  platform?: string;
  recognizer: Recognizer;
  agent: VoiceAgent;
  /** The shared clawdcursor server for instant commands (instant.ts); unset = every request goes to the agent. */
  instant?: ToolCaller;
  /**
   * Cancels every call of a request still in that server (bridge.ts stopCalls): at each Stop. A call already there (an instant
   * command or the agent's, waiting on the pill's Pause or for the person to be idle) would otherwise act after the Stop.
   */
  stopCalls?: () => void;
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
  /** The pill and the voice cards (link.ts). Unset: push-to-talk only, no hands-free, nothing drawn. */
  link?: Link;
  /** The wake word is wanted: resolves true when this computer can afford it (wake.ts), false when it is too slow. Dormant listening starts once it is true. */
  wakeCheck?: Promise<boolean>;
  /** The hotkey as the person knows it ("Ctrl+Win"), for the lines printed when it listens or goes dormant. */
  hotkeyLabel?: string;
  /** Gives control back (`clawdcursor resume`) after the pill's Stop: asked for at the next deliberate request, not before. */
  resume?: () => Promise<boolean>;
  /** A typed "exit" or "quit": ends realtime the way Ctrl+C does. */
  quit?: () => void;
  /** Whether a stop is in force right now (stopped.json). After the pill's Stop, something else may already have lifted it. */
  stopInForce?: () => boolean;
  /** The wake word is on: realtime starts dormant (mic open, wake word only) and returns to dormant after a request. */
  startDormant?: boolean;
  /** One line per dormant utterance for the trace file (CLAWD_WAKE_TRACE=1): the time and what the transcriber heard, matched or not. No audio. Without it nothing said while dormant is kept. */
  wakeTrace?: (line: string) => void;
  /** Overrides, for tests. */
  instantRetryMs?: number;
  turnMaxMs?: number;
  micRetryMs?: number[];
  idleMs?: number;
  /** Learning from troubled runs (learn.ts): the review call, where the run and its lesson are kept, and the menu's Lessons row. */
  learn?: { count(): number; open(): void; save(run: RunRecord, lesson: string | null): void; review(run: RunRecord): { done: Promise<string | null>; cancel(): void } };
  /** The optional report (report.ts): sends it and returns the line to show. Only called after the person confirms the card. */
  report?: () => Promise<string>;
  followMs?: number;
  joinMs?: number;
  incompleteMs?: number;
  /** How long after the person stops talking a free answer to a card is sent (default CARD_GRACE_MS). */
  cardGraceMs?: number;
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
  /** Requests waiting for the one running. `hf`: said hands-free (a tap to dormant drops those); held-hotkey and typed ones are deliberate and stay. */
  private queue: Queued[] = [];
  private running = false;
  private aborting = false;                           // the running request has been told to stop and has not ended yet
  private closed = false;
  private saved = 0;
  private instantLog: string[] = [];                 // what instant commands did since the agent's last turn
  private cut: CutRun[] = [];                         // runs that did not finish, which the agent no longer remembers (recapLine)
  private inflight = 0;                               // recordings released and not yet transcribed

  // Hands-free (a tap of the hotkey, or "hey realtime"): idle = push-to-talk only with the mic closed; listening = the mic stays
  // open and what is said is gated (gate.ts); dormant = the mic stays open for the wake word only.
  private state: 'idle' | 'listening' | 'dormant' = 'idle';
  private wakeReady = false;                        // the machine can afford the wake word (wakeCheck came back true)
  private wakeOff = false;                          // ... or it cannot
  private recordedAt = 0;
  private micLive = false;                            // the mic has delivered audio since it was opened: only then does the pill say listening
  private pillState: PillState | null = null;
  private thread: Thread | null = null;
  private card: CardInfo | null = null;
  private cardFromDormant = false;                  // the card woke it from dormant: back to dormant when it ends
  private cardForced = false;                         // hands-free was started only to hear this card's answer
  private cardWrong = false;
  private cardHinted = false;
  private cardWaitHinted = false;
  /** The free answer being said to the open card: shown in its text box, sent CARD_GRACE_MS after the person stops (answerCard). */
  private cardDraft: { text: string; timer: ReturnType<typeof setTimeout> | null; since: number } | null = null;
  /** The words the card is asking about ("Was that a yes?"): not sent, unless a yes comes next. */
  private cardAsked: string | null = null;
  private resumeNeeded = false;                    // the pill's Stop is still in force: the next request gives control back first
  private resuming: Promise<boolean> | null = null;
  /** A short hands-free request held back for the rest of the sentence (see holdShort). */
  private joining: { text: string; endedAt?: number; timer: ReturnType<typeof setTimeout>; since: number; ctx?: HeardCtx; said?: Said } | null = null;
  /** The last agent run, for a correction that comes after it; and the troubled run waiting for its review, and the review under way. */
  private lastRun: { rec: RunRecord; doneAt: number; settled: boolean } | null = null;
  private reviewDue: { rec: RunRecord; doneAt: number; settled: boolean }[] = [];
  private reviewing: { run: { rec: RunRecord; doneAt: number; settled: boolean }; cancel(): void } | null = null;
  private addressed = false;                         // a tap or a wake just now: the next hands-free utterance is for realtime, whatever it says
  private idleTimer: ReturnType<typeof setTimeout> | null = null;
  private lastDoneAt = 0;
  private lastLevelAt = 0;
  private hf: Utterance = freshUtterance();
  private hfDecoding = 0;
  private earlyBusy = false;                          // one early decode at a time

  // what the menu shows and changes
  private agentKind: 'claude' | 'codex';
  private modelName: string | undefined;
  private avail: { claude: AgentAvail; codex: AgentAvail };
  private wakeWanted: boolean;
  private micName: string | undefined;
  private hotkeyLabel: string | undefined;
  private held = false;                             // the person's Pause is on
  private step: string | null = null;
  private lastMenu = '';
  private detectedAt: number;
  private detecting = false;
  private micList: MicDevice[] = [];
  private micListAt = -Infinity;
  private wakeCheckP: Promise<boolean> | undefined;
  private speechIds: string[] = [];
  private speechIdsAt = -Infinity;
  private speechBusy: string | null = null;           // "Downloading speech model 45%" / "Loading speech model": one at a time
  private keyCapture: (() => void) | null = null;
  private keyCaptureTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(private readonly d: SessionDeps) {
    this.agentKind = d.menu?.agent ?? 'claude'; this.modelName = d.menu?.model; this.avail = d.menu?.avail ?? { claude: 'ok', codex: 'ok' };
    this.wakeCheckP = d.wakeCheck;
    if (d.menu?.speech) d.menu.speech.changed = () => this.refreshMenu();
    if (d.menu?.codexModels) d.menu.codexModels.changed = () => this.refreshMenu();
    this.wakeWanted = d.menu?.wake ?? true; this.micName = d.menu?.mic; this.hotkeyLabel = d.hotkeyLabel;
    this.detectedAt = (d.clock ?? Date.now)();
    const link = d.link;
    if (!link) return;
    this.thread = new Thread(lines => link.lines(lines));
    link.onCard = c => this.cardUp(c);
    link.onCardEnd = id => this.cardDown(id);
    link.onStep = text => { this.thread?.add('step', text); this.step = text; this.refreshMenu(); };   // whole: a long one rolls on the pill, none of its words are cut
    link.onChoose = id => this.choose(id);
    link.onListen = () => this.listenNow();
    link.onHeld = on => { this.held = on; this.refreshMenu(); };
  }

  /** Something said is on its way (being recorded, transcribed or queued): it would be lost if realtime stopped now. */
  busy(): boolean { return this.recording || this.inflight > 0 || this.hfDecoding > 0 || !!this.joining || this.hf.speaking || this.queue.length > 0; }

  start(): void {
    this.d.hook.start(ev => this.onKey(ev));
    this.watchWakeCheck();
    if (this.d.startDormant) this.startDormant();
    this.showPill();   // the pill is up, and blank, while realtime runs
  }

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
    this.closeMic();
    this.preroll = []; this.prerollSamples = 0;
  }

  private clearArmTimer(): void { if (this.armTimer) { clearTimeout(this.armTimer); this.armTimer = null; } }

  /** Start the microphone; false (and a message) when it cannot be opened. */
  private openMic(): boolean {
    if (this.mic) return true;   // hands-free keeps it open: the hotkey uses the same one
    try {
      const mic = this.d.newMic(this.micIndex());
      mic.onLost = why => this.micLost(mic, why);
      mic.start(c => this.onAudio(c));
      this.mic = mic;
      return true;
    } catch (e) {
      if (!this.retrying) this.d.out(`Cannot open the microphone: ${(e as Error).message}`);
      return false;
    }
  }

  /** The mic is given up, unless hands-free (listening or dormant) keeps it. */
  private closeMic(force = false): void {
    if (!force && this.state !== 'idle') return;
    this.mic?.stop(); this.mic = null;
    this.micLive = false; this.reopened = null;
    this.showPill();
  }

  // ── a dead microphone (unplugged, or taken by another app): dropped and reopened with a growing wait ──

  private micRetry: ReturnType<typeof setTimeout> | null = null;
  private retrying = false;

  /** The attempt that reopened the mic, until it delivers audio: only then is it back. Lost before that, it is the same outage. */
  private reopened: number | null = null;

  private micLost(m: Mic, why: string): void {
    if (this.mic !== m || this.closed) return;
    const again = this.reopened;
    this.reopened = null;
    try { m.stop(); } catch { /* gone */ }
    this.mic = null; this.micLive = false; this.armed = false; this.clearArmTimer();
    if (this.recording) { this.recording = false; this.chunks = []; this.samples = 0; }
    this.resetHf();
    this.showPill();
    if (this.state === 'idle') return;   // nothing needs it until the next hold
    this.retrying = true; this.micGone = true;
    if (again === null) { this.d.out(`Microphone lost (${why}), retrying.`); this.thread?.add('ack', 'Microphone lost, retrying'); }
    this.retryMic(again === null ? 0 : again + 1);   // a reopen that died before any audio: the wait keeps growing
  }

  private micGone = false;                       // the mic is lost and being retried: the menu offers a retry now

  private retryMic(attempt: number, now = false): void {
    const waits = this.d.micRetryMs ?? [1000, 2000, 5000, 10000, 30000];
    this.refreshMenu();
    this.micRetry = setTimeout(() => {
      this.micRetry = null;
      if (this.closed || this.mic || this.state === 'idle') { this.retrying = false; this.micGone = false; this.refreshMenu(); return; }
      if (this.openMic()) {
        this.retrying = false; this.micGone = false;
        this.reopened = attempt;   // said to be back at its first audio (onAudio): an open that fails a moment later is not back
        this.rewake();
        this.showPill();
      } else this.retryMic(attempt + 1);
    }, now ? 0 : waits[Math.min(attempt, waits.length - 1)]);
    this.micRetry.unref?.();
  }

  private onAudio(c: Float32Array): void {
    // The pill says Listening only once the open mic has really delivered audio, and (for the pre-open at a chord's first key) not before the chord formed.
    if (!this.micLive) { this.micLive = true; this.showPill(); }   // audio flows: from now on a recording or listening is real
    if (this.reopened !== null) { this.reopened = null; this.d.out('Microphone is back.'); this.thread?.add('ack', 'Microphone is back'); }
    if (this.armed) {   // before the chord: only the last PREROLL_SECONDS are kept
      this.preroll.push(c); this.prerollSamples += c.length;
      while (this.preroll.length > 1 && this.prerollSamples - this.preroll[0].length >= PREROLL_SECONDS * SAMPLE_RATE) this.prerollSamples -= this.preroll.shift()!.length;
      return;
    }
    if (this.recording) { this.level(c); this.append(c); return; }
    if (this.state === 'listening') { this.level(c); this.hfFeed(c); }
    else if (this.state === 'dormant') this.dormantAudio(c);
  }

  // ── the wake word, heard by the speech model: each utterance while dormant is cut at a pause, as hands-free does ──

  private dz = freshUtterance();
  private dzQuiet = 0;                              // quiet heard since the last speech, in samples
  private dzAfterQuiet = false;                    // the utterance now being cut began after WAKE_QUIET_MS of quiet
  private lastWakeDecodeAt = -Infinity;
  private wakeBusy = false;                          // one wake decode at a time: speech that comes meanwhile is dropped, unheard

  private rewake(): void { this.dz = freshUtterance(); this.dzQuiet = Math.round(WAKE_QUIET_MS / 1000 * SAMPLE_RATE); this.dzAfterQuiet = true; }

  private dormantAudio(c: Float32Array): void {
    if (!this.wakeReady || !this.wakeWanted || this.wakeBusy) return;   // no work until the machine is known to afford it, nor while one is being decoded
    const was = this.dz.speaking;
    this.feedUtterance(this.dz, c, () => this.endDormant());
    if (!was && this.dz.speaking) { this.dzAfterQuiet = this.dzQuiet >= WAKE_QUIET_MS / 1000 * SAMPLE_RATE; this.dzQuiet = 0; }
    else if (!this.dz.speaking) this.dzQuiet += c.length;
    this.earlyWake(this.dz);
  }

  /**
   * Dormant while a request runs: "hey realtime" is said to stop it, so the start of the utterance is checked at its first short
   * pause (or 2 s in), not only once it has ended. Under the same guards as the wake check, and once per utterance. The check at
   * the end of the utterance still runs: it wakes realtime and reads what followed the phrase.
   */
  private earlyWake(h: Utterance): void {
    if (!h.speaking || h.paused || this.earlyBusy || !this.working() || this.card || !this.dzAfterQuiet || this.clock() - this.lastWakeDecodeAt < WAKE_MIN_GAP_MS) return;
    const paused = h.silent >= EARLY_PAUSE_MS / 1000 * SAMPLE_RATE && h.samples - h.silent >= MIN_UTTERANCE_SECONDS * SAMPLE_RATE;
    if (!paused && h.samples < WAKE_HEAD_SECONDS * SAMPLE_RATE) return;
    h.paused = true;
    this.decodeEarly(joined(h, WAKE_HEAD_SECONDS * SAMPLE_RATE), t => {
      if (this.state === 'dormant' && !this.card && matchWake(t).woke) this.barge(heardNote(t));
    });
  }

  /** Decode the start of an utterance that is still being said, in turn with the other decodes; `then` gets the text unless realtime has closed. */
  private decodeEarly(audio: Float32Array, then: (text: string) => void): void {
    this.earlyBusy = true;
    const p = this.decoding.then(() => this.d.recognizer.transcribe(audio));
    this.decoding = p.catch(() => undefined);
    p.then(t => { if (!this.closed) then(t.trim()); }, () => undefined).finally(() => { this.earlyBusy = false; });
  }

  /** An utterance heard while dormant: its first 2 s are decoded; only if that starts with the phrase is the rest looked at. Nothing is kept or logged unless CLAWD_WAKE_TRACE is on. */
  private endDormant(): void {
    const h = this.dz;
    const spoken = h.samples - h.silent;
    const keep = Math.min(h.samples, spoken + Math.round(0.2 * SAMPLE_RATE));
    const audio = new Float32Array(keep);
    let at = 0;
    for (const c of h.chunks) { if (at >= keep) break; const part = c.length > keep - at ? c.subarray(0, keep - at) : c; audio.set(part, at); at += part.length; }
    const afterQuiet = this.dzAfterQuiet;
    this.rewake();
    this.dzQuiet = h.silent;   // the pause that ended this utterance is quiet before the next
    if (spoken < MIN_UTTERANCE_SECONDS * SAMPLE_RATE || !afterQuiet || this.clock() - this.lastWakeDecodeAt < WAKE_MIN_GAP_MS) return;
    this.lastWakeDecodeAt = this.clock();
    const trace = (what: string) => { try { this.d.wakeTrace?.(`${new Date(this.clock()).toISOString()} ${what}`); } catch { /* a trace must never matter */ } };
    const ended = this.clock();
    this.wakeBusy = true;
    const decode = (a: Float32Array) => { const p = this.decoding.then(() => this.d.recognizer.transcribe(a)); this.decoding = p.catch(() => undefined); return p; };
    const head = audio.length > WAKE_HEAD_SECONDS * SAMPLE_RATE ? audio.slice(0, WAKE_HEAD_SECONDS * SAMPLE_RATE) : audio;
    void (async () => {
      let heard = '';
      let m = matchWake(await decode(head).then(t => { heard = t; trace(`heard ${JSON.stringify(t.trim())}`); return t; }));
      if (m.woke && head !== audio) {   // the utterance goes on past the head: what comes after the phrase is read from all of it
        const whole = await decode(audio);
        trace(`whole ${JSON.stringify(whole.trim())}`);
        const w = matchWake(whole);
        if (w.woke) { m = w; heard = whole; }
      }
      trace(m.woke ? 'woke' : 'not the phrase');
      if (!m.woke || this.closed || this.state !== 'dormant') return;
      this.wakeUp();
      this.barge(heardNote(heard));   // said while a request runs, the phrase stops it; what followed it is the new request
      // "Hey realtime, open Paint": the rest is the request. After a phrase said without the calling word, only a clear instruction is.
      if (m.rest && (m.called || isInstruction(m.rest, { followUp: false }))) {
        this.d.out(`You: ${m.rest}`);
        this.dispatch(m.rest, 'hf', ended);
      }
    })().catch(() => { /* a decode that failed hears nothing: still dormant */ }).finally(() => { this.wakeBusy = false; });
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
    this.resetHf();   // speech half-heard hands-free is dropped: the held key is the request now, it must not be sent a second time
    this.chunks = []; this.samples = 0;
    this.splitter = new ChunkSplitter(); this.texts = [];
    const lead = this.armed ? this.preroll : null;
    if (this.armed) { this.armed = false; this.clearArmTimer(); this.preroll = []; this.prerollSamples = 0; }
    else if (!this.openMic()) return;
    this.recording = true;
    this.recordedAt = this.clock();
    this.d.out('Listening... (release to send)');
    for (const c of lead ?? []) this.append(c);   // what was heard between the first key and the chord
  }

  /** Stop the microphone; the recording, if there is one, is returned. */
  private takeRecording(): Float32Array | null {
    if (!this.recording) return null;
    this.recording = false;
    this.closeMic();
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
    if (this.d.link && released - this.recordedAt < TAP_MS) { this.tap(); return; }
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
    this.chain = this.chain.then(() => this.transcribe(texts, released)).finally(() => { this.inflight--; this.showPill(); });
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
    if (!text) { this.d.out('(no speech heard, ignored)'); this.showPill(); return; }
    this.d.out(`You: ${text}  (${seconds(this.clock() - released)})`);
    this.dispatch(text, 'ptt');
  }

  /** What was heard, from the held hotkey ('ptt': meant for realtime) or hands-free ('hf': only if the gate says it is). */
  private dispatch(heard: string, source: 'ptt' | 'hf', endedAt?: number, typed = false, said?: Said): void {
    if (this.closed) return;
    const woke = stripWake(heard);
    const text = woke.text;
    if (woke.woke && source === 'hf' && this.state === 'dormant') this.wakeUp();
    // Decoded after listening ended (a tap to dormant, the idle time): said before that, so not a request now.
    if (source === 'hf' && this.state !== 'listening') return;
    // "Hey realtime" said while a request runs stops it: what follows the phrase is the new request, and the phrase alone means
    // stop and listen. Not with a question open: there the phrase comes before the answer ("hey realtime, yes").
    const barged = woke.woke && source === 'hf' && !this.card && (this.barge(heardNote(heard)) || !!said?.barged);
    // Its early decode stopped the work (the wake phrase or a stop word, heard at the first pause): the utterance was said to
    // realtime, whatever the whole of it reads as. Realtime keeps listening, and what is said next is for it.
    const stoppedEarly = source === 'hf' && !!(said?.barged || said?.stopped);
    if (stoppedEarly) { this.addressed = true; this.armIdle(); }
    if (!text) { if (woke.woke) this.thread?.add('ack', 'Listening.'); if (barged) this.addressed = true; this.showPill(); return; }
    // A stop behind a short reaction ("Perfect. Stop.") is a stop too. Not at a card: there "no, cancel" is its answer.
    const order = this.card ? text : afterReaction(text);
    if (stoppedEarly && isStopWord(order, true)) { this.showPill(); return; }   // the stop its early decode already acted on
    // Said at the microphone, or to realtime (after the wake phrase or a tap): what a hands-free answer to a card must be.
    const spoken = source === 'hf' && !typed && (woke.woke || this.addressed || !!said?.near);
    // A card that came up while realtime was not listening (dormant, or with hands-free off) is answered by speech at the
    // microphone only: talk across the room answers nothing, and stops nothing.
    const fromRoom = source === 'hf' && !typed && !spoken && !!this.card && (this.cardFromDormant || this.cardForced);
    // A word that is one of the card's own options ("Stop", "Cancel") picks that option: it is the answer, not a stop.
    const option = !fromRoom && this.card?.choices?.length ? matchCard(text, this.card) : null;
    const picks = !!option && 'choice' in option;
    // The wider stop words ("wait", "hold on") only while something runs, and never from the room at such a card.
    if (!picks && isStopWord(order, this.running && !fromRoom)) { this.abortAll(`Stopped (${typed ? 'typed' : 'heard'} ${quoted(text)}).`); return; }
    if (this.card) {
      if (fromRoom) { this.hintUnclear(); this.showPill(); return; }
      this.answerCard(text, source === 'ptt', typed, spoken);
      return;
    }
    // A lone filler, "okay", "and" or "yes" (the start of a sentence, or said to oneself) is never a request, follow-up or not. Keep listening, still addressed if it was.
    if (source === 'hf' && isLoneWord(text)) { this.showPill(); return; }
    // ... and the rest of it is a request only when it is an instruction ("wait, open Notepad instead"). Anything else was the
    // stop and nothing more, or the early decode misheard: never a reason to go dormant.
    if (stoppedEarly && !woke.woke && whileRunning(text, true) === 'ignore') { this.d.out('(not an instruction: listening)'); this.showPill(); return; }
    if (source === 'hf' && this.joining) { this.joinHeld(text, endedAt, said); return; }
    const addressed = source === 'hf' && this.addressed;
    if (source === 'hf') this.addressed = false;   // for this one utterance only
    const ctx: HeardCtx = { woke: woke.woke, addressed, said: addressed ? { ...said, sure: true } : said };
    if (source === 'hf' && this.holdIncomplete(text, endedAt, ctx)) return;
    this.finish(text, source, endedAt, ctx, true);
  }

  /** A request is running and has not been told to stop. */
  private working(): boolean { return this.running && !this.aborting; }

  /** Speech interrupts the running request: it is killed and the queue dropped, as "stop" does. False when nothing was running. `why` is printed, so that a stop nobody expected can be traced to what was heard. */
  private barge(why: string): boolean {
    if (!this.working()) return false;
    this.abortAll(`Stopped (${why}).`);
    return true;
  }

  /** The rest of the path for a transcript: the gate (not for realtime: dormant), the short hold, then the agent. */
  private finish(text: string, source: 'ptt' | 'hf', endedAt: number | undefined, ctx: HeardCtx, mayHold: boolean): void {
    if (source === 'hf' && !ctx.woke && !ctx.addressed) {
      // While a request runs, what is not an instruction is the room talking: it neither stops the work nor waits in the queue,
      // and realtime keeps listening (the person may still say "stop").
      if (this.working()) { if (whileRunning(text) === 'ignore') { this.d.out('(not an instruction: ignored while working)'); this.showPill(); return; } }
      // The follow-up window is measured from when the person began to speak: a long question ends, and is decoded, well after it.
      else if (!isInstruction(text, { followUp: !this.running && (ctx.said?.startedAt ?? this.clock()) - this.lastDoneAt < (this.d.followMs ?? FOLLOW_MS) })) {
        this.goDormant("that was not for me");
        return;
      }
    }
    if (mayHold && source === 'hf' && this.holdShort(text, endedAt, ctx.said)) return;
    this.sendHeard(text, source, endedAt, ctx.said);
  }

  private sendHeard(text: string, source: 'ptt' | 'hf', endedAt?: number, said?: Said): void {
    // Said hands-free while a request runs: a new instruction that stands on its own stops it and runs instead (gate.ts
    // whileRunning), when it was long and loud enough or said right after a tap or the wake phrase. Anything else waits its turn.
    if (source === 'hf' && said?.sure && this.working() && whileRunning(text) === 'interrupt') this.barge(`a new instruction: ${quoted(text)}`);
    // A hands-free request has no key release to stamp: what the person did with the mouse and keys up to the end of what
    // they said is theirs, and must not make the agent's first act wait or be refused as user activity (core/handoff.ts).
    if (source === 'hf' && endedAt !== undefined) this.d.handoff?.stamp(endedAt);
    this.thread?.add('you', `You: ${text}`);
    this.submit(text, source === 'hf', said?.opened, said?.startedAt);
  }

  /**
   * A few words said hands-free may be half a sentence ("Can I call you ... something else?"): they wait JOIN_MS for more.
   * Not held: an instant or media command, which is complete as it is. Whatever is said next is joined to them and sent as one request.
   */
  private holdShort(text: string, endedAt?: number, said?: Said): boolean {
    const ms = this.d.joinMs ?? JOIN_MS;
    if (ms <= 0 || text.split(/\s+/).length > JOIN_WORDS) return false;
    if ((this.d.instant && matchInstant(text)) || (this.d.media && matchMedia(text))) return false;
    this.hold(text, endedAt, ms, undefined, said);
    return true;
  }

  /** Hands-free text that stops mid-sentence waits INCOMPLETE_MS before the gate has seen it; the gate then judges it with what it was said with (a wake, a tap). */
  private holdIncomplete(text: string, endedAt: number | undefined, ctx: HeardCtx): boolean {
    const ms = this.d.incompleteMs ?? INCOMPLETE_MS;
    if (ms <= 0 || !seemsIncomplete(text)) return false;
    this.hold(text, endedAt, ms, ctx);
    return true;
  }

  private hold(text: string, endedAt: number | undefined, ms: number, ctx?: HeardCtx, said: Said | undefined = ctx?.said): void {
    const since = this.clock();
    const fire = (): void => {
      const h = this.joining;
      if (!h || this.closed) return;
      // Speech has started (or is being decoded): it joins this one when it arrives, so wait for it (up to a limit).
      if ((this.hf.speaking || this.hfDecoding > 0) && this.clock() - h.since < 8000) { h.timer = setTimeout(fire, 100); h.timer.unref?.(); return; }
      this.joining = null;
      if (ctx) this.finish(h.text, 'hf', h.endedAt, ctx, false); else this.sendHeard(h.text, 'hf', h.endedAt, h.said);
    };
    const timer = setTimeout(fire, ms);
    timer.unref?.();
    this.joining = { text, endedAt, timer, since, ctx, said };
    this.showPill();
  }

  private joinHeld(more: string, endedAt?: number, said?: Said): void {
    const h = this.joining!;
    clearTimeout(h.timer); this.joining = null;
    const lower = /^I\b/.test(more) ? more : more.replace(/^[A-Z]/, c => c.toLowerCase());
    const text = `${h.text.replace(/[\s.,;:!?]+$/, '')} ${lower}`;
    // What is known of the two halves: the first one's early open, and either one long and loud enough to interrupt.
    const both: Said | undefined = h.said || said ? { opened: h.said?.opened, sure: h.said?.sure || said?.sure, startedAt: h.said?.startedAt ?? said?.startedAt } : undefined;
    // A short hold had already passed the gate: what it joins is for realtime too. Still unfinished, either kind waits again.
    const ctx: HeardCtx = { ...(h.ctx ?? { woke: false, addressed: true }), said: both };
    if (this.holdIncomplete(text, endedAt ?? h.endedAt, ctx)) return;
    if (!h.ctx) { this.sendHeard(text, 'hf', endedAt ?? h.endedAt, both); return; }
    this.finish(text, 'hf', endedAt ?? h.endedAt, ctx, true);
  }

  private submit(text: string, hf = false, opened?: EarlyOpen, saidAt?: number): void {
    this.noteCorrection(text, saidAt);
    if (this.resumeNeeded && this.d.stopInForce && !this.d.stopInForce()) this.resumeNeeded = false;   // lifted by someone else already
    if (!this.resumeNeeded || !this.d.resume) { this.submitNow(text, hf, opened); return; }
    // The stop halts every clawdcursor process, other agents included, so it is lifted only now that the person asks for something.
    this.resuming ??= this.d.resume().then(ok => ok, () => false).then(ok => ok || !(this.d.stopInForce?.() ?? true)).then(ok => { if (ok) this.resumeNeeded = false; this.resuming = null; return ok; });
    void this.resuming.then(ok => {
      if (this.closed) return;
      if (ok) this.submitNow(text, hf, opened);
      else { this.d.out('Could not give control back; run `clawdcursor resume`.'); this.thread?.add('ack', 'Could not give control back.'); this.showPill(); }
    });
  }

  private submitNow(text: string, hf = false, opened?: EarlyOpen): void {
    const media = this.d.media ? matchMedia(text) : null;
    if (media) {
      void this.runMedia(media).then(why => { if (why !== null && !this.closed) this.enqueue({ text: `${text}\n\n${TRIED_DIRECTLY}`, hf }); });
      return;
    }
    this.enqueue({ text, hf, opened });
  }

  private enqueue(req: Queued): void {
    this.dropReview();   // a new request always goes first
    if (this.running) { this.queue.push(req); if (!this.aborting) this.d.out('queued'); return; }   // behind a request told to stop, it is next, not "queued"
    void this.run(req);
  }

  /** Not queued and not an agent turn: the key is pressed now (the release was already stamped as the person's own input). */
  /** null when it was done; otherwise why not (the request then goes to the agent). */
  private async runMedia(cmd: InstantCommand): Promise<string | null> {
    const started = this.clock();
    const r = await runInstant(cmd, this.d.media!);
    if (this.closed) return null;
    if (r.ok) {
      this.d.out(`Done in ${seconds(this.clock() - started)} (instant, certainty ${SCORE.unverified}%): ${r.text}`);
      this.thread?.add('instant', r.text);
      this.lastDoneAt = this.clock();
      if (cmd.startsAudio) this.goDormant('media is playing');
      return null;
    }
    const why = lastLine(r.text);
    this.d.out(`Instant command failed (${why}); passing it to the agent.`);
    return why;
  }

  private async run(first: Queued): Promise<void> {
    this.running = true;
    this.step = null;
    this.showPill();
    let req: Queued | undefined = first;
    while (req !== undefined && !this.closed) {
      this.aborting = false;   // the request that was told to stop has ended
      const next = req.text;
      const submitted = this.clock();
      const epoch = this.stopEpoch;
      const direct = await this.tryInstant(req);
      if (this.stopEpoch !== epoch) {   // Stop came while the instant command was working: the request is over, not handed to the agent
        this.thread?.add('ack', 'Stopped.');
        req = this.queue.shift();
        continue;
      }
      if (direct === 'done') { this.lastRun = null; req = this.queue.shift(); continue; }
      this.thread?.add('ack', 'On it.');
      this.d.certainty?.reset();
      const asked = next;
      let tooLong = false;
      const limit = setTimeout(() => {
        tooLong = true;
        this.endCard();
        this.d.stopCalls?.();
        this.d.agent.abort();
      }, this.d.turnMaxMs ?? TURN_MAX_MS);
      limit.unref?.();
      let reply: Awaited<ReturnType<VoiceAgent['send']>>;
      try { reply = await this.d.agent.send(this.withRecap(this.withInstantContext(direct ?? next))); } finally { clearTimeout(limit); }
      if (this.closed) break;
      if (tooLong) {
        this.d.out('That took too long, so I stopped.');
        this.thread?.add('done', 'That took too long, so I stopped.');
      } else if (!reply.stopped) {
        this.d.out(`${reply.ok ? 'Done' : 'Failed'} in ${seconds(this.clock() - submitted)}${reply.ok && this.sure() ? ` (${this.sure()})` : ''}: ${wholeReply(reply.text)}`);
        this.thread?.add('done', `${wholeReply(reply.text)}${reply.ok && this.sure() ? ` (${this.sure()})` : ''}`);
      } else this.thread?.add('ack', 'Stopped.');
      this.lastDoneAt = this.clock();
      this.noteRun(asked, this.clock() - submitted, reply, tooLong);
      this.noteCut(asked, this.clock() - submitted, reply, tooLong);
      if (!reply.stopped && startsMedia(asked)) this.goDormant('media is playing');
      req = this.queue.shift();
    }
    this.running = false; this.aborting = false;
    this.startReview();
    // A request from the held hotkey leaves hands-free as it was (dormant, when the wake word is on); one in hands-free
    // keeps listening for a follow-up, then goes dormant when the idle time is up.
    this.armIdle();
    this.showPill();
  }

  // ── learning from troubled runs (learn.ts) ──

  /** The run just finished: kept for a correction, and due for review when it was troubled. A Stop alone is not trouble. */
  private noteRun(request: string, ms: number, reply: { stopped?: boolean; calls?: RunRecord['calls'] }, tooLong: boolean): void {
    if (!this.d.learn) return;
    if (reply.stopped && !tooLong) { this.lastRun = null; return; }
    const run = { rec: { request, ms, calls: reply.calls ?? [] }, doneAt: this.clock(), settled: false };
    this.lastRun = run;
    if (troubleOf(run.rec).length) this.makeDue(run);
  }

  private makeDue(run: { rec: RunRecord; doneAt: number; settled: boolean }): void {
    if (!this.reviewDue.includes(run)) this.reviewDue.push(run);
  }

  /** The person's next request, soon after a run, is a correction ("no", "that's wrong"): that run was troubled. */
  private noteCorrection(text: string, saidAt: number = this.clock()): void {
    const r = this.lastRun;
    if (!this.d.learn || !r || r.settled || r.rec.correction || saidAt - r.doneAt >= (this.d.followMs ?? FOLLOW_MS) || !isCorrection(text)) return;
    r.rec.correction = text;
    if (this.reviewing?.run !== r) this.makeDue(r);
  }

  /** The troubled run is recorded, with its lesson or without one. Once. */
  private settle(run: { rec: RunRecord; settled: boolean }, lesson: string | null): void {
    if (run.settled) return;
    run.settled = true;
    try { this.d.learn?.save(run.rec, lesson); } catch { /* a record must never matter */ }
    this.refreshMenu();
  }

  /** After the run is shown and nothing else is waiting: the one review call. */
  private startReview(): void {
    if (!this.d.learn || this.closed || this.running || this.queue.length) return;
    const run = this.reviewDue.shift();
    if (!run) return;
    let h: { done: Promise<string | null>; cancel(): void };
    try { h = this.d.learn.review(run.rec); } catch { this.settle(run, null); return; }
    this.reviewing = { run, cancel: h.cancel };
    void h.done.then(s => s, () => null).then(s => {
      if (this.reviewing?.run !== run) return;   // dropped meanwhile: already recorded
      this.reviewing = null;
      if (s && !this.closed) { this.d.out(`Note to self: ${s}`); this.thread?.add('ack', s); }
      this.settle(run, s);
      this.startReview();
    });
  }

  /** A request came while the review was running: the review is dropped, the run is still recorded. */
  private dropReview(): void {
    const r = this.reviewing;
    if (!r) return;
    this.reviewing = null;
    r.cancel();
    this.settle(r.run, null);
  }

  /**
   * What the agent has not been told: a line for each instant command, from the matcher's own words (the command and the app or
   * site the person named). Nothing from clawdcursor's result goes in: a window title is screen text, and in the user message it
   * would pass for the person's words. The agent can read the window itself, through the tools, where core marks it untrusted.
   */
  private noteInstant(done: string): void {
    this.instantLog.push(noted(done));
    if (this.instantLog.length > MAX_INSTANT_NOTES) this.instantLog.shift();
  }

  /** The request with what was done directly since the last agent turn in front of it (then forgotten): the agent has no other way to know. */
  private withInstantContext(text: string): string {
    if (!this.instantLog.length) return text;
    const line = `(Since your last turn, done directly: ${this.instantLog.join('; ')}.)`.slice(0, MAX_INSTANT_CHARS);
    this.instantLog = [];
    return `${line}\n\n${text}`;
  }

  /**
   * A run that was stopped, ran out of time or failed: the agent's conversation went with it (a stop kills the process, and the
   * next request starts a new one), so the next request is told of it (recapLine). A run that ends well has been told: forgotten.
   */
  private noteCut(request: string, ms: number, reply: { ok: boolean; stopped?: boolean; calls?: CallRec[] }, tooLong: boolean): void {
    if (reply.ok && !reply.stopped && !tooLong) { this.cut = []; return; }
    this.cut.push({ request, ms, how: tooLong ? 'timed out' : reply.stopped ? 'stopped' : 'failed', calls: reply.calls ?? [], at: this.clock() });
    if (this.cut.length > MAX_CUT_RUNS) this.cut.shift();
  }

  /** The request with the runs that did not finish in front of it. They stay until a run ends well: one that is stopped too loses them again. */
  private withRecap(text: string): string {
    const line = recapLine(this.cut, this.clock());
    return line ? `${line}\n\n${text}` : text;
  }

  /**
   * 'done' when instant commands handled the request; otherwise the text for the agent (changed after a refusal, or with its
   * first clause done), or null for the request as it is. A request that starts by opening an app ("open Paint and draw a
   * horse") has that clause run here and the rest sent on with a note that it is open; one whose first clause was run while
   * it was still being said (openEarly) is only compared with it, and never opens anything more.
   */
  private async tryInstant(req: Queued): Promise<'done' | string | null> {
    const text = req.text;
    const rest = (lead: { cmd: InstantCommand; rest: string }): 'done' | string => lead.rest ? `${openNote(lead.cmd)} ${lead.rest.replace(/^./, c => c.toUpperCase())}` : 'done';
    if (req.opened) {
      const ok = await req.opened.ok;
      const whole = matchInstant(text);   // "Open Paint." and nothing after it
      const lead = whole ? { cmd: whole, rest: '' } : leadOpen(text, true);
      // Heard differently in the end: the whole request goes to the agent, which is told what was opened (withInstantContext).
      if (!lead || JSON.stringify(lead.cmd.call) !== req.opened.call) return null;
      if (!ok) return `${text}\n\n${TRIED_DIRECTLY}`;
      const at = this.instantLog.lastIndexOf(noted(lead.cmd.done));
      if (at >= 0) this.instantLog.splice(at, 1);   // the note in front of the rest says it
      return rest(lead);
    }
    if (!this.d.instant) return null;
    const cmd = matchInstant(text);
    if (cmd) return await this.doInstant(cmd) ? 'done' : `${text}\n\n${TRIED_DIRECTLY}`;
    const lead = leadOpen(text);
    if (!lead) return null;
    return await this.doInstant(lead.cmd, false) ? rest(lead) : `${text}\n\n${TRIED_DIRECTLY}`;
  }

  /** Run one instant command and say how it went. True when it was done (`note`: kept for the agent's next turn). */
  private async doInstant(cmd: InstantCommand, note = true): Promise<boolean> {
    if (!this.d.instant) return false;
    const started = this.clock();
    const epoch = this.stopEpoch;
    this.d.certainty?.reset();
    let r = await runInstant(cmd, this.d.instant);
    // The person was using the mouse or keyboard (clawdcursor refuses to act on top of them): a moment later they have usually let go,
    // and a second try is far cheaper than the agent's. Not while they hold the hotkey (they are talking), and only once.
    if (!r.ok && USER_BUSY.test(r.text) && !this.closed && this.stopEpoch === epoch) {
      await new Promise<void>(res => { const t = setTimeout(res, this.d.instantRetryMs ?? INSTANT_RETRY_MS); t.unref?.(); });
      if (!this.closed && !this.recording && !this.armed && this.stopEpoch === epoch) r = await runInstant(cmd, this.d.instant);
    }
    if (this.closed) return true;
    // A Stop came meanwhile: the command was cancelled with it (stopCalls), and is not tried again or reported as a failure.
    if (this.stopEpoch !== epoch && !r.ok) return false;
    if (r.ok) { if (note) this.noteInstant(cmd.done); this.d.out(`Done in ${seconds(this.clock() - started)} (instant${this.sure() ? `, ${this.sure()}` : ''}): ${r.text}`); this.thread?.add('instant', r.text); this.lastDoneAt = this.clock(); return true; }
    const why = lastLine(r.text);
    this.d.out(`Instant command failed (${why}); passing it to the agent.`);
    return false;
  }

  /** What the bridge's record of the steps says (certainty.ts), not the agent's words: '' when nothing was done. */
  private sure(): string { return this.d.certainty?.describe() ?? ''; }

  private cancelByKey(): void {
    this.takeRecording();   // what was being recorded is dropped, not sent
    this.abortAll('Cancelled (Escape).');
  }

  /** Kill the running request and drop what is queued: the next request starts a fresh agent. */
  /** An open card ends, as the person's "End task": nothing is left waiting on an answer that will not come. */
  private endCard(): void {
    const c = this.card;
    if (!c) return;
    this.card = null;
    this.dropDraft();
    this.d.link?.answer(c.id, { end: true });
  }

  /** Counts each Stop (spoken or the pill's): a request that was waiting on something else sees it changed and gives up. */
  private stopEpoch = 0;

  private abortAll(message: string): void {
    this.stopEpoch++;
    const had = this.running || this.queue.length > 0 || !!this.card;
    this.queue = [];
    if (this.joining) { clearTimeout(this.joining.timer); this.joining = null; }
    this.endCard();
    this.d.stopCalls?.();   // also with nothing running: an app being opened early (openEarly) is a call too
    if (this.working()) { this.aborting = true; this.d.agent.abort(); }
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

  // ── hands-free, the pill, and voice answers to cards ──

  /** What the pill shows now, from what is really happening; sent only when it changes. */
  private showPill(): void {
    this.pillNow();
    this.refreshMenu();
  }

  private pillNow(): void {
    const link = this.d.link;
    if (!link || this.closed) return;
    const listening = this.micLive && (this.recording || this.state === 'listening');
    const s: PillState = this.recording && listening ? 'listening'
      : this.inflight > 0 || this.hfDecoding > 0 ? 'transcribing'
      : this.running ? 'working'
      : listening ? 'listening'
      : this.state === 'dormant' ? 'dormant'
      : 'idle';
    if (s === this.pillState) return;
    this.pillState = s;
    link.pill(s);
  }

  /** The mic level for the pill's bars, about ten times a second. */
  private level(c: Float32Array): void {
    const link = this.d.link;
    if (!link) return;
    const now = this.clock();
    if (now - this.lastLevelAt < LEVEL_EVERY_MS) return;
    this.lastLevelAt = now;
    link.level(Math.min(1, rms(c) * 6));
  }

  /** A short press of the hotkey: hands-free starts, or pauses. */
  private tap(): void {
    if (this.state === 'listening') {
      this.takeRecording();
      // Hands-free requests still waiting were room audio or said before this tap: they are not run now (the one already running is),
      // nor is a short one held to be joined to what comes next.
      const held = this.joining ? 1 : 0;
      if (this.joining) { clearTimeout(this.joining.timer); this.joining = null; }
      const dropped = this.queue.filter(q => q.hf).length + held;
      if (dropped) { this.queue = this.queue.filter(q => !q.hf); this.d.out(`Dropped ${dropped} queued request${dropped === 1 ? '' : 's'}.`); }
      this.goDormant('tapped');
      return;
    }
    this.beginListening();
  }

  /** The pill's play button: the same as a tap that starts hands-free, and nothing when it already listens or records. */
  /** Local test hook (test-feed.ts): a line of text handled as an utterance said right after a tap. */
  feedLine(text: string): void {
    if (this.closed) return;
    if (this.state !== 'listening') this.listenNow();
    this.addressed = true;
    this.d.out(`You: ${text}`);
    this.dispatch(text, 'hf', this.clock());
  }

  /**
   * A line typed in realtime's terminal: the person's own request, as deliberate as one said holding the hotkey, so no wake
   * word or gate. It answers a card too. Typed "hey realtime" wakes a dormant realtime to listen.
   */
  typed(line: string): void {
    const text = line.trim();
    if (this.closed || !text) return;
    this.d.handoff?.stamp(this.clock());   // the typing is the person's own input: clawdcursor need not wait for it to go quiet
    // Only the exact word ends realtime (as Ctrl+C does); it never reaches the agent, which could close the person's front app.
    if (/^(?:exit|quit)$/i.test(text)) { this.d.quit?.(); return; }
    if (this.state === 'dormant' && stripWake(text).woke) this.wakeUp();
    this.dispatch(text, 'ptt', undefined, true);
  }

  private listenNow(): void {
    if (this.closed || this.state === 'listening' || this.recording || this.armed) return;
    this.beginListening();
  }

  private beginListening(): void {
    this.state = 'listening';   // before the recording is dropped, so that the mic it holds stays open
    this.takeRecording();
    this.startListening();
    this.addressed = this.state === 'listening';   // the person tapped on purpose: what they say next is for us
  }

  private startListening(quiet = false): void {
    if (!this.openMic()) { this.state = 'idle'; return; }
    this.state = 'listening';
    this.resetHf();
    if (!quiet) { this.d.out(`Listening. Tap ${this.key()} to pause.`); this.thread?.add('ack', 'Listening.'); }
    this.armIdle();
    this.showPill();
  }

  /** Realtime starts dormant when the wake word is on: the mic must be open for "hey realtime" to be heard at all. */
  private startDormant(): void {
    if (!this.wakeCheckP || !this.openMic()) return;   // no wake word, or no mic: push-to-talk only, mic closed
    this.state = 'dormant';
    this.rewake();
  }

  /** Whether this computer can afford the wake word comes in once the speech model is loaded and timed. Too slow: it is off, and the mic that was opened only for it is closed. */
  private watchWakeCheck(): void {
    const p = this.wakeCheckP;
    void p?.then(ok => {
      if (this.closed || p !== this.wakeCheckP) return;   // closed, or a newer check (another speech model) took over
      if (ok) {
        this.wakeReady = true; this.wakeOff = false; this.refreshMenu();
        if (this.wakeWanted && this.state === 'idle' && !this.mic && !this.recording && !this.armed) { this.startDormant(); this.showPill(); }   // it was off for the last model
        return;
      }
      this.wakeOff = true; this.refreshMenu();
      this.d.out(`Wake word off: this PC is too slow for it; tap ${this.key()}.`);
      if (this.state === 'dormant' && !this.card) { this.state = 'idle'; this.closeMic(); this.showPill(); }
    }, () => { if (p !== this.wakeCheckP) return; this.wakeOff = true; this.refreshMenu(); if (this.state === 'dormant') { this.state = 'idle'; this.closeMic(); this.showPill(); } });
  }

  /** Another speech model is in use: whether this computer can afford the wake word with it is asked again (it is not heard meanwhile). */
  private recheckWake(p: Promise<boolean>): void {
    this.wakeCheckP = p; this.wakeReady = false; this.wakeOff = false;
    this.watchWakeCheck();
    this.refreshMenu();
  }

  /** The mic stays open, but only the wake word is listened for. */
  private goDormant(why: string, quiet = false): void {
    if (this.state === 'idle' || this.closed) return;
    if (!this.wakeWanted) {   // the wake word is switched off: nothing is left to listen for, so the mic closes
      this.state = 'idle'; this.addressed = false;
      if (this.idleTimer) { clearTimeout(this.idleTimer); this.idleTimer = null; }
      this.resetHf();
      if (!quiet) this.d.out(`Stopped listening (${why}). Tap ${this.key()} to talk.`);
      this.closeMic();
      return;
    }
    this.state = 'dormant';
    this.addressed = false;
    if (this.idleTimer) { clearTimeout(this.idleTimer); this.idleTimer = null; }
    this.resetHf();
    this.rewake();
    const wakes = this.wakes();
    if (!quiet) this.d.out(`Dormant (${why}). ${wakes ? "Say 'hey realtime' or tap" : 'Tap'} ${this.key()}${wakes ? '' : ' (wake word off)'}.`);
    this.showPill();
  }

  private key(): string { return this.hotkeyLabel ?? 'the hotkey'; }
  /** The wake word is on: wanted, and this PC can afford it. */
  private wakes(): boolean { return !!this.wakeCheckP && !this.wakeOff && this.wakeWanted; }

  private wakeUp(): void {
    if (this.state !== 'dormant') return;
    this.state = 'listening';
    this.addressed = true;
    this.resetHf();
    this.d.out('Listening.');
    this.thread?.add('ack', 'Listening.');
    this.armIdle();
    this.showPill();
  }

  /** Dormant after a while with nothing said to realtime; not while it works, asks, or hears someone speak. */
  private armIdle(): void {
    if (this.state !== 'listening') return;
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = setTimeout(() => {
      this.idleTimer = null;
      if (this.state !== 'listening') return;
      if (this.running || this.card || this.recording || this.inflight > 0 || this.hfDecoding > 0 || this.hf.speaking) { this.armIdle(); return; }
      this.goDormant('nothing said');
    }, this.d.idleMs ?? IDLE_MS);
    this.idleTimer.unref?.();
  }

  private resetHf(): void { this.hf = freshUtterance(); }

  /** Hands-free listening: cut the audio into utterances at pauses (an energy threshold), and decode each. */
  private hfFeed(c: Float32Array): void { this.feedUtterance(this.hf, c, () => this.endUtterance()); this.early(this.hf); this.cardPartial(this.hf); }

  /** Loud enough, for long enough, to be speech at the microphone (an answer to a card), not talk across the room. */
  private near(h: Utterance): boolean { return h.loud >= ANSWER_MIN_SECONDS * SAMPLE_RATE && h.power / h.loud >= INTERRUPT_RMS; }

  /**
   * The answer to a card with a text box, while it is still being said: every CARD_PARTIAL_SECONDS of speech the utterance so
   * far is decoded and shown in the box, after what was already heard. Only speech that counts as an answer (at the microphone,
   * or after a tap or the wake phrase), one decode at a time, and not on a computer too slow for the wake word: there the box
   * fills when the sentence ends.
   */
  private cardPartial(h: Utterance): void {
    const card = this.card;
    if (!card?.input || !h.speaking || this.earlyBusy || this.hfDecoding > 0 || this.inflight > 0 || this.wakeOff) return;
    if (h.samples - h.shownAt < CARD_PARTIAL_SECONDS * SAMPLE_RATE) return;
    h.shownAt = h.samples;
    if (!this.addressed && !this.near(h)) return;
    this.decodeEarly(joined(h, h.samples), heard => {
      const text = stripWake(heard).text;
      if (this.card !== card || this.state !== 'listening' || h.ended || this.hf !== h || !text || onlyFiller(text)) return;   // answered, or the whole of it is on its way
      this.d.link?.draft?.(card.id, joinAnswer(this.cardDraft?.text, text));
    });
  }

  /** An app named at the start of a sentence may be opened before the sentence ends: instant commands are on, nothing runs or waits, and control is not stopped. */
  private canOpenEarly(): boolean { return !!this.d.instant && !this.running && !this.queue.length && !this.joining && !this.card && !this.resumeNeeded; }

  /**
   * Decode the start of the utterance being said (EARLY_SECONDS, EARLY_PAUSE_MS), when that can change anything: a request is
   * running (the wake phrase or a stop word stops it now) or an app could be opened. Never while another transcription is under
   * way or waiting (the full decode comes first), with a question open, or on a computer too slow for the wake word.
   */
  private early(h: Utterance): void {
    if (!h.speaking || this.earlyBusy || this.hfDecoding > 0 || this.inflight > 0 || this.card || this.wakeOff) return;
    const working = this.working();
    if (!working && !this.canOpenEarly()) return;
    const atMark = h.tries < EARLY_SECONDS.length && h.samples >= EARLY_SECONDS[h.tries] * SAMPLE_RATE;
    const atPause = working && !h.paused && h.silent >= EARLY_PAUSE_MS / 1000 * SAMPLE_RATE && h.samples - h.silent >= MIN_UTTERANCE_SECONDS * SAMPLE_RATE;
    if (!atMark && !atPause) return;
    if (atMark) h.tries++; else h.paused = true;
    this.decodeEarly(joined(h, h.samples), text => {
      if (this.state !== 'listening' || (this.hf !== h && !h.ended) || this.card || !text) return;   // the utterance was dropped meanwhile
      const woke = stripWake(text);
      if (this.working()) {
        if (woke.woke) { h.said.barged = true; this.barge(heardNote(text)); }
        else if (isStopWord(afterReaction(text), true)) { h.said.stopped = true; this.abortAll(`Stopped (${heardNote(text)}).`); }
        if (atMark) h.tries = EARLY_SECONDS.length;   // the phrase is at the start or it is not there
        return;
      }
      const lead = h.said.opened || !this.canOpenEarly() ? null : leadOpen(woke.text.replace(/[\s.,;:!?…]+$/, ''));
      if (lead) h.said.opened = this.openEarly(lead.cmd);
      // A second look only at what may still become "open <app> and ...".
      if (lead || !/^(?:open|launch|start|switch|focus|bring|go)\b/i.test(afterReaction(woke.text).replace(/^(?:(?:okay|ok|so|alright|well|now|hey|um+|uh+|please|(?:can|could|would|will) you)\b[\s,.!]+)+/i, ''))) h.tries = EARLY_SECONDS.length;
    });
  }

  /** Run the open command heard at the start of a sentence now. What the person did up to this moment is their own input, as at the end of a request. */
  private openEarly(cmd: InstantCommand): EarlyOpen {
    this.d.handoff?.stamp(this.clock());
    return { call: JSON.stringify(cmd.call), ok: this.doInstant(cmd).catch(() => false) };
  }

  private feedUtterance(h: Utterance, c: Float32Array, end: () => void): void {
    const level = rms(c);
    const loud = level >= SPEECH_RMS;
    if (!h.speaking) {
      if (!loud) {
        h.pre.push(c); h.preSamples += c.length;
        while (h.pre.length > 1 && h.preSamples - h.pre[0].length >= HF_PREROLL_SECONDS * SAMPLE_RATE) h.preSamples -= h.pre.shift()!.length;
        return;
      }
      h.speaking = true; h.silent = 0;
      h.chunks = h.pre; h.samples = h.preSamples; h.pre = []; h.preSamples = 0;
    }
    h.chunks.push(c); h.samples += c.length;
    h.silent = loud ? 0 : h.silent + c.length;
    if (loud) { h.loud += c.length; h.power += level * c.length; }
    if (h.silent >= (UTTERANCE_END_MS / 1000) * SAMPLE_RATE || h.samples >= MAX_UTTERANCE_SECONDS * SAMPLE_RATE) end();
  }

  private endUtterance(): void {
    const h = this.hf;
    const audio = joined(h, h.samples);
    const spoken = h.samples - h.silent;
    this.resetHf();
    if (spoken < MIN_UTTERANCE_SECONDS * SAMPLE_RATE) return;
    h.ended = true;
    h.said.sure = h.loud >= INTERRUPT_MIN_SECONDS * SAMPLE_RATE && h.power / h.loud >= INTERRUPT_RMS;
    h.said.near = this.near(h);
    this.hfDecoding++;
    this.showPill();
    const started = this.clock();
    const ended = started;   // the utterance ended (and its pause was heard) now
    h.said.startedAt = ended - Math.round(h.samples / SAMPLE_RATE * 1000);
    const p = this.decoding.then(() => this.d.recognizer.transcribe(audio));
    this.decoding = p.catch(() => undefined);
    p.then(text => {
      const t = text.trim();
      if (t && !this.closed) { this.d.out(`You: ${t}  (${seconds(this.clock() - started)})`); this.dispatch(t, 'hf', ended, false, h.said); }
    }, (e: Error) => this.d.out(`Could not transcribe: ${e.message}`)).finally(() => { this.hfDecoding--; this.showPill(); });
  }

  private cardUp(c: CardInfo): void {
    if (this.closed) return;
    this.dropDraft();
    this.card = c; this.cardWrong = false; this.cardHinted = false; this.cardWaitHinted = false;
    this.d.out(`Question: ${c.message}${c.choices ? `  [${c.choices.join(' / ')}]` : ''}  (say your answer)`);
    // A card is listened to at once, whatever realtime was doing, and with no wake word. Hands-free is started just for the
    // answer (and ended after it) when it was not on; with no microphone the card is still typed into or clicked.
    if (this.state === 'idle') { this.startListening(true); this.cardForced = (this.state as string) === 'listening'; }
    else if (this.state === 'dormant') {
      // Listening just for the answer: not a wake (nothing said after it is for realtime unasked), and dormant again after it.
      this.cardFromDormant = true;
      this.state = 'listening'; this.resetHf(); this.armIdle(); this.showPill();
    }
  }

  private cardDown(id: number): void {
    if (this.card && this.card.id !== id) return;
    this.card = null;
    this.dropDraft();
    if (this.cardForced) { this.cardForced = false; this.state = 'idle'; this.closeMic(); }
    if (this.cardFromDormant) { this.cardFromDormant = false; if (this.state === 'listening') this.goDormant('answered', true); }
    this.armIdle();
    this.showPill();
  }

  /** Said once a card: speech that was not clearly an answer said at the microphone. */
  private hintUnclear(): void {
    if (this.cardHinted) return;
    this.cardHinted = true;
    this.d.out(`Not heard clearly: say it again closer to the mic, or hold ${this.key()} to dictate.`);
  }

  private dropDraft(): void {
    if (this.cardDraft?.timer) clearTimeout(this.cardDraft.timer);
    this.cardDraft = null;
    this.cardAsked = null;
  }

  private sendAnswer(card: CardInfo, a: CardAnswer): void {
    this.card = null;
    this.dropDraft();
    this.d.out(`Answered: ${describeAnswer(a, card)}`);
    this.d.link?.answer(card.id, a);
  }

  /**
   * What was said or typed to the open card.
   *   - Held dictation and a typed line are deliberate: a yes, a no, an option, or the card's free reply, sent at once.
   *   - Hands-free: a yes, a no, or an option by its number or name is sent at once. Anything else is a free answer when the
   *     card has a text box or options and it was `spoken` (at the microphone, or after a tap or the wake phrase): it is
   *     shown in the card's box and sent CARD_GRACE_MS after the person stops talking, with what they add meanwhile. Words
   *     that stop mid-sentence ("okay, let's say um") are never sent as they are: they wait for the rest. Fillers alone
   *     answer nothing, and neither does quieter speech. On a card with options, a lone yes or no that picks none of them
   *     ("sure", "okay") is such a free answer too: the agent reads it.
   *   - On a card about sending, deleting or paying, a yes that says more than the card did (maybeYes) is neither pressed nor
   *     sent: the card asks "Was that a yes?" (askYes). A yes then, said at the microphone, sends the whole of it, so that
   *     "yes, but change the subject first" is never cut down to a yes. A no is the card's no; other words are a new answer.
   */
  private answerCard(text: string, held: boolean, typed = false, spoken = false): void {
    const card = this.card!;
    const asked = this.cardAsked;
    if (asked !== null && plainYes(text, card, typed)) {
      if (held || spoken) this.sendAnswer(card, { reply: `${asked}${/[.!?]$/.test(asked) ? '' : '.'} Yes.` });
      else this.hintUnclear();
      return;
    }
    if (held) {
      const a = matchCard(text, card, true, typed);
      if (a) { this.sendAnswer(card, a); return; }
      if (!this.cardWrong) { this.cardWrong = true; this.d.out('I did not catch which: say yes, no, the number or the name.'); }
      return;
    }
    // "Send it" after words that were waiting for their end sends them as they are.
    if (this.cardDraft && SEND_NOW.test(text.trim())) { this.sendAnswer(card, { reply: this.cardDraft.text }); return; }
    const whole = joinAnswer(this.cardDraft?.text, text);
    // With words already waiting, the two halves may name an option together ("Draw on the ... checkerboard"); and an option
    // named by itself is still that option. A yes or a no then is part of the sentence, not the card's answer.
    const named = this.cardDraft ? [whole, text].map(t => matchCard(t, card)).find(a => !!a && 'choice' in a) : matchCard(text, card);
    // A yes that says more than the card did, now or in the words already waiting, goes the way of a free answer: it is asked about.
    const picked = goesAhead(named, card) && maybeYes(whole, card) ? null : named;
    // "No" to "Was that a yes?" on a card with no options is told to the agent: it does not end the task, as a plain no there does.
    if (picked) { this.sendAnswer(card, asked !== null && 'end' in picked ? { reply: text } : picked); return; }
    // A lone yes or no that picked no option above ("Uh sure." on [Finished / Cancel]) is an answer too, for the agent to read.
    // Not with words already waiting: there a lone word is the middle of the sentence.
    const yesNo = !!card.choices?.length && !this.cardDraft && isYesNo(text);
    const free = (card.input || !!card.choices?.length) && spoken && (yesNo || (!isLoneWord(text) && !onlyFiller(text)));
    if (!free) {
      // A filler in the middle of an answer ("um") means more is coming: the words so far wait a little longer.
      if (this.cardDraft) { this.armDraft(card); return; }
      // Anything else is only said once what to do.
      if (card.input) this.hintUnclear();
      else if (!this.cardWrong) { this.cardWrong = true; this.d.out('I did not catch which: say yes, no, the number or the name.'); }
      return;
    }
    if (asked !== null) { this.cardAsked = null; this.d.link?.note?.(card.id, ''); }
    this.cardDraft = { text: whole, timer: this.cardDraft?.timer ?? null, since: this.clock() };
    this.d.link?.draft?.(card.id, whole);
    this.armDraft(card);
  }

  /** The yes in these words may not have been for the card: send nothing, and ask. */
  private askYes(card: CardInfo, text: string): void {
    this.dropDraft();
    this.cardAsked = text;
    this.d.out(`Heard ${quoted(text)}. ${WAS_THAT_A_YES}`);
    this.d.link?.note?.(card.id, WAS_THAT_A_YES);
  }

  /** (Re)start the wait before the free answer is sent. Words that stop mid-sentence are not sent: they wait for the rest. */
  private armDraft(card: CardInfo): void {
    const d = this.cardDraft;
    if (!d) return;
    if (d.timer) { clearTimeout(d.timer); d.timer = null; }
    d.since = this.clock();
    if (seemsIncomplete(d.text)) {
      if (!this.cardWaitHinted) { this.cardWaitHinted = true; this.d.out('(waiting for the rest of your answer: keep talking, or say "send it")'); }
      return;
    }
    const fire = (): void => {
      if (this.cardDraft !== d || this.card !== card || this.closed) return;
      // The person is talking again (or it is being decoded): what they say is added when it arrives, so wait for it (up to a limit).
      if ((this.hf.speaking || this.hfDecoding > 0 || this.recording || this.inflight > 0) && this.clock() - d.since < CARD_SPEECH_WAIT_MS) { d.timer = setTimeout(fire, 100); d.timer.unref?.(); return; }
      if (maybeYes(d.text, card)) this.askYes(card, d.text);
      else this.sendAnswer(card, { reply: d.text });
    };
    d.timer = setTimeout(fire, this.d.cardGraceMs ?? CARD_GRACE_MS);
    d.timer.unref?.();
  }

  /**
   * The pill's Stop: the work stops, realtime stays. The running request is killed and the queue dropped, an open question is
   * closed, and it goes dormant (idle, with no wake word). The stop stays in force (it halts every clawdcursor process, other
   * agents included) until the next request, which gives control back first (submit).
   */
  pillStop(): void {
    if (this.closed) return;
    const wasRunning = this.running;
    this.stopEpoch++;
    this.queue = [];
    this.d.stopCalls?.();
    if (this.working()) { this.aborting = true; this.d.agent.abort(); }
    if (this.card) { this.endCard(); if (this.cardForced) { this.cardForced = false; this.state = 'idle'; this.closeMic(); } }
    const wakes = this.wakes();
    if (this.state !== 'idle') {
      this.state = this.wakeWanted ? 'dormant' : 'idle'; this.addressed = false;
      if (this.idleTimer) { clearTimeout(this.idleTimer); this.idleTimer = null; }
      this.resetHf();
      this.rewake();
      if (this.state === 'idle') this.closeMic();
    }
    this.resumeNeeded = true;
    this.d.out(`Stopped (the pill). ${wakes ? "Say 'hey realtime' or tap" : 'Tap'} ${this.key()}.`);
    if (!wasRunning) this.thread?.add('ack', 'Stopped.');   // a running request adds it itself when it ends
    this.showPill();
  }

  // ── the pill's right-click menu: built from this state (menu.ts), and a chosen row applied here ──

  private micIndex(): number | undefined {
    return this.micName ? this.d.mics?.().find(m => m.name === this.micName)?.index : undefined;
  }

  /** The menu as it is now, sent when it differs from the last one. Looking the CLIs up again (rarely) never waits. */
  private refreshMenu(): void {
    const m = this.d.menu, link = this.d.link;
    if (!m || !link || this.closed) return;
    const now = this.clock();
    if (m.detect && !this.detecting && now - this.detectedAt >= MENU_REFRESH_MS) {
      this.detecting = true; this.detectedAt = now;
      void m.detect().then(a => { this.avail = a; }, () => undefined).finally(() => { this.detecting = false; this.refreshMenu(); });
    }
    if (this.d.mics && now - this.micListAt >= MICS_REFRESH_MS) { try { this.micList = this.d.mics(); } catch { this.micList = []; } this.micListAt = now; }
    const sp = m.speech;
    if (sp && now - this.speechIdsAt >= MICS_REFRESH_MS) { try { this.speechIds = sp.installed(); } catch { this.speechIds = []; } this.speechIdsAt = now; }
    const speech: SpeechOption[] = (sp?.models ?? []).map(x => ({ ...x, installed: this.speechIds.includes(x.id) }));
    const menu = buildMenu({
      mode: this.state, working: this.running ? this.step ?? '' : null, card: !!this.card, held: this.held, micLost: this.micGone,
      keyCapture: this.keyCapture !== null,
      ...(this.d.learn ? { lessons: this.d.learn.count() } : {}),
      ...(this.d.report ? { report: true } : {}),
      agent: this.agentKind, model: this.modelName, avail: this.avail, codexModels: m.codexModels?.list, signingIn: this.signingIn?.agent,
      wakeOn: this.wakes(), wakeCan: !!this.wakeCheckP && !this.wakeOff, wakeTooSlow: this.wakeOff,
      speech, speechCurrent: (this.d.menu?.speech?.current ?? ''), speechBusy: this.speechBusy ?? sp?.busy?.() ?? null,
      hotkey: this.hotkeyLabel ?? 'the hotkey', mics: this.micList, mic: this.micName,
    });
    const json = JSON.stringify(menu);
    if (json === this.lastMenu) return;
    this.lastMenu = json;
    link.menu(menu);
  }

  private say(text: string): void { this.d.out(text); this.thread?.add('ack', text); }

  /** A row chosen on the pill's menu. (Pause, resume and stop are done by the pill's own paths in core.) */
  private choose(id: string): void {
    const m = this.d.menu;
    if (this.closed || !m) return;
    const [kind, a, b] = id.split(':');
    if (kind === 'model' && (a === 'claude' || a === 'codex') && b) this.chooseModel(a, b);
    else if (kind === 'signin' && (a === 'claude' || a === 'codex')) void this.signIn(a);
    else if (id === 'signin-cancel') { if (this.signingIn) { this.signingIn.cancelled = true; this.signingIn.stop.abort(); } }
    else if (id === 'wake:toggle') this.toggleWake();
    else if (kind === 'mic' && a) this.chooseMic(Number(a));
    else if (id === 'hotkey:change') this.changeHotkey();
    else if (id === 'lessons:open') this.d.learn?.open();
    else if (id === 'report:send') void this.askReport();
    else if (kind === 'speech' && a) this.chooseSpeech(a);
    else if (kind === 'speech-get' && a) void this.downloadSpeech(a);
    else if (id === 'fix:mic') { if (this.micGone) { if (this.micRetry) { clearTimeout(this.micRetry); this.micRetry = null; } this.retryMic(0, true); } }
    else if (id === 'quit') m.quit();
    this.refreshMenu();
  }

  private reporting = false;
  /** The menu's Send report: a card first, and nothing is sent unless the person picks Send (by click or by voice). */
  private async askReport(): Promise<void> {
    if (!this.d.report || this.reporting) return;
    const link = this.d.link;
    if (!link?.ask) { this.say("Can't show the report card."); return; }
    this.reporting = true;
    try {
      const choice = await link.ask(`${REPORT_QUESTION} ${REPORT_DETAIL}`, ['Send', 'Cancel']);
      if (this.closed) return;
      if (choice !== 'Send') { this.say('Report not sent.'); return; }
      this.say('Sending report…');
      this.say(await this.d.report());
    } catch { /* a report must never matter */ } finally { this.reporting = false; }
  }

  /** The model for the next request, in a fresh conversation: never changes the one that is running. */
  private chooseModel(agent: 'claude' | 'codex', alias: string): void {
    const m = this.d.menu!;
    const model = alias === 'default' ? undefined : alias;
    const offered = agent === 'claude' ? CLAUDE_ALIASES : (m.codexModels?.list ?? []).map(x => x.alias);
    if (model !== undefined && !offered.includes(model)) return;
    if (this.avail[agent] !== 'ok') { this.say(`${AGENT_NAMES[agent]} is ${this.avail[agent] === 'signin' ? 'not signed in' : 'not installed'}.`); return; }
    if (agent === this.agentKind && model === this.modelName) return;
    if (!m.switchAgent(agent, model)) return;
    this.agentKind = agent; this.modelName = model;
    m.save({ agent, model });
    this.say(`Model: ${modelText(agent, model)}${this.running ? ' (from the next request).' : '.'}`);
  }

  private signingIn: SigningIn | null = null;
  /** The menu's Sign in: the agent's own sign-in in the browser, then that agent is used, unless the person chose another model meanwhile. */
  private async signIn(agent: 'claude' | 'codex'): Promise<void> {
    const m = this.d.menu!;
    if (!m.signIn || this.signingIn || this.avail[agent] !== 'signin') return;
    const name = AGENT_NAMES[agent], stop = new AbortController(), now: SigningIn = { agent, stop };
    const before = `${this.agentKind}:${this.modelName ?? ''}`;
    this.signingIn = now;
    this.say(`Sign in to ${name} in your browser.`);
    const timer = setTimeout(() => stop.abort(), SIGN_IN_MS);
    let got: AgentAvail = 'signin';
    try { got = await m.signIn(agent, stop.signal); } catch { /* said below */ } finally { clearTimeout(timer); this.signingIn = null; }
    if (this.closed) return;
    this.avail = { ...this.avail, [agent]: got };
    if (got !== 'ok') this.say(now.cancelled ? 'Sign-in cancelled.' : `The ${name} sign-in did not finish. Try again from the menu, or run \`clawdcursor doctor\`.`);
    else {
      this.say(`Signed in to ${name}.`);
      if (agent === this.agentKind) m.switchAgent(agent, this.modelName);   // it was in use: a fresh conversation on the new sign-in
      else if (before === `${this.agentKind}:${this.modelName ?? ''}`) this.chooseModel(agent, 'default');
    }
    this.refreshMenu();
  }

  private toggleWake(): void {
    const m = this.d.menu!;
    if (this.wakeWanted) {
      this.wakeWanted = false;
      m.save({ wake: false });
      this.say(`Wake word off. Tap ${this.key()} to talk.`);
      if (this.state === 'dormant' && !this.card) { this.state = 'idle'; this.addressed = false; this.resetHf(); this.closeMic(); }
      return;
    }
    if (!this.wakeCheckP || this.wakeOff) { this.say('The wake word is not available on this PC.'); return; }
    this.wakeWanted = true;
    m.save({ wake: undefined });
    this.say("Wake word on. Say 'hey realtime'.");
    if (this.state === 'idle' && !this.mic && !this.recording && !this.armed) { this.startDormant(); this.showPill(); }
  }

  private chooseMic(index: number): void {
    const dev = (this.d.mics?.() ?? []).find(x => x.index === index);
    if (!dev) { this.say('That microphone is gone.'); return; }
    this.micName = dev.name;
    this.d.menu!.save({ mic: dev.name });
    this.micList = this.d.mics?.() ?? this.micList; this.micListAt = this.clock();
    this.say(`Microphone: ${dev.name}.`);
    // An open microphone is reopened on the new device (a recording in progress finishes on the old one; the next open uses the new).
    if (!this.mic || this.recording || this.armed || this.state === 'idle') return;
    const old = this.mic; this.mic = null; this.micLive = false;
    try { old.stop(); } catch { /* gone */ }
    this.retrying = true;
    if (this.openMic()) { this.retrying = false; this.resetHf(); this.rewake(); this.showPill(); return; }
    this.micGone = true;
    this.d.out('Microphone lost (could not open it), retrying.');
    this.retryMic(0);
  }

  private speechLabel(id: string): string { return this.d.menu?.speech?.models.find(x => x.id === id)?.label ?? id; }

  /** Another installed speech model, from the next decode on. The new one is loaded and warmed first; the old one is let go once nothing is decoding with it. */
  private chooseSpeech(id: string): void {
    const sp = this.d.menu?.speech;
    if (!sp || id === (this.d.menu?.speech?.current ?? '') || !sp.models.some(x => x.id === id)) return;
    if (!sp.installed().includes(id)) { this.say('That speech model is not downloaded yet.'); return; }
    if (this.speechBusy || sp.busy?.()) { this.say('Wait for the speech model to finish.'); return; }
    void this.switchSpeech(id);
  }

  private async switchSpeech(id: string): Promise<void> {
    const sp = this.d.menu!.speech!, label = this.speechLabel(id);
    this.speechBusy = 'Loading speech model';
    this.say(`Loading ${label} ...`);
    this.refreshMenu();
    try {
      const r = await sp.switchTo(id);
      if (this.closed) return;
      this.d.menu!.save({ speech: id });
      this.say(`Speech model: ${label}.`);
      if (r.wake) this.recheckWake(r.wake);
    } catch (e) {
      if (!this.closed) this.say(`Could not load ${label}: ${(e as Error).message}`);
    } finally { this.speechBusy = null; this.refreshMenu(); }
  }

  /** The confirmed download of a speech model that is not in place: in the background, one at a time, then it is used. */
  private async downloadSpeech(id: string): Promise<void> {
    const sp = this.d.menu?.speech;
    if (!sp || !sp.models.some(x => x.id === id)) return;
    if (sp.installed().includes(id)) { this.chooseSpeech(id); return; }
    if (this.speechBusy || sp.busy?.()) { this.say((this.speechBusy ?? sp.busy?.() ?? '').startsWith('Downloading') ? 'A speech model is already downloading.' : 'Wait for the speech model to finish.'); return; }
    const label = this.speechLabel(id);
    let last = -1;
    const show = (pct: number) => { if (pct === last) return; last = pct; this.speechBusy = `Downloading speech model ${pct}%`; this.refreshMenu(); };
    this.say(`Downloading ${label} ...`);
    show(0);
    try {
      await sp.download(id, show);
    } catch (e) {
      this.speechBusy = null;
      if (!this.closed) this.say(`Could not download ${label}: ${(e as Error).message}`);
      this.refreshMenu();
      return;
    }
    this.speechBusy = null; this.speechIdsAt = -Infinity;
    if (this.closed) return;
    this.say(`Downloaded ${label}.`);
    await this.switchSpeech(id);
  }

  private endKeyCapture(): void {
    if (this.keyCaptureTimer) { clearTimeout(this.keyCaptureTimer); this.keyCaptureTimer = null; }
    const cancel = this.keyCapture;
    this.keyCapture = null;
    try { cancel?.(); } catch { /* gone */ }
  }

  /** The next chord pressed becomes the hotkey: checked as `clawdcursor hotkey` checks it, saved, and in use at once. */
  private changeHotkey(): void {
    if (this.keyCapture) return;
    if (!this.d.hook.capture || !this.d.hook.rebind) { this.say('Change the hotkey with `clawdcursor hotkey`.'); return; }
    this.say('Press the new hotkey (Esc cancels).');
    this.armKeyCapture();
  }

  /** Waits for a chord, for HOTKEY_CAPTURE_MS. A chord that is refused says why and waits again (the time starts over); Escape or the time ends it. */
  private armKeyCapture(): void {
    this.keyCapture = this.d.hook.capture!(spec => {
      this.endKeyCapture();
      if (!this.hotkeyPressed(spec)) this.armKeyCapture();
      this.refreshMenu();
    });
    this.keyCaptureTimer = setTimeout(() => { this.endKeyCapture(); this.say('Hotkey unchanged.'); this.refreshMenu(); }, HOTKEY_CAPTURE_MS);
    this.keyCaptureTimer.unref?.();
  }

  /** True when that settles it (the hotkey is changed, or Escape cancelled); false when the chord was refused and another is wanted. */
  private hotkeyPressed(spec: string | null): boolean {
    if (spec === null) { this.say('Hotkey unchanged.'); return true; }
    const r = checkHotkey(spec, this.d.platform ?? process.platform);
    if ('error' in r) { this.say(`That cannot be the hotkey: ${r.error} Press another.`); return false; }
    try { this.d.hook.rebind!(spec); } catch (e) { this.say(`That cannot be the hotkey: ${(e as Error).message} Press another.`); return false; }
    this.hotkeyLabel = r.ok;
    this.d.menu!.save({ hotkey: spec });
    this.say(`Hotkey: ${r.ok}.`);
    return true;
  }

  /** Release the keyboard hook and the microphone, and kill the agent process. */
  shutdown(): void {
    if (this.closed) return;
    this.closed = true;
    this.dropDraft();
    this.recording = false; this.armed = false; this.releasing = null;
    // Each step on its own: one that fails must not skip the rest (the server is closed after this returns).
    const safely = (fn: () => void): void => { try { fn(); } catch { /* shutting down */ } };
    safely(() => this.clearArmTimer());
    if (this.postTimer) { clearTimeout(this.postTimer); this.postTimer = null; }
    if (this.micRetry) { clearTimeout(this.micRetry); this.micRetry = null; }
    this.endKeyCapture();
    safely(() => this.signingIn?.stop.abort());
    safely(() => this.mic?.stop()); this.mic = null;
    safely(() => this.d.hook.stop());
    this.dropReview();
    for (const r of this.reviewDue.splice(0)) this.settle(r, null);
    if (this.joining) { clearTimeout(this.joining.timer); this.joining = null; }
    this.queue = [];
    this.state = 'idle';
    if (this.idleTimer) { clearTimeout(this.idleTimer); this.idleTimer = null; }
    safely(() => this.thread?.clear());
    safely(() => this.d.link?.pill('idle'));
    safely(() => this.d.agent.close());
    safely(() => this.d.handoff?.clear());
  }
}

/** What the agent is told when a direct attempt failed. The reason stays in the terminal: tool text can hold a window title, which is screen text. */
const TRIED_DIRECTLY = "(Tried directly first; it didn't go through. Do it yourself.)";

/** Audio being cut into one utterance at a pause (feedUtterance). */
interface Utterance {
  pre: Float32Array[]; preSamples: number; chunks: Float32Array[]; samples: number; speaking: boolean; silent: number;
  /** Its loud chunks: how many samples, and their RMS summed over those samples (the mean level is power / loud). */
  loud: number; power: number;
  /** How much of it had been said when a card's text box last showed it (cardPartial). */
  shownAt: number;
  /** Early decodes: how many of EARLY_SECONDS are used, whether the one at a pause is, and what they did. `ended`: cut and sent to be decoded whole. */
  tries: number; paused: boolean; ended: boolean; said: Said;
}
const freshUtterance = (): Utterance => ({ pre: [], preSamples: 0, chunks: [], samples: 0, speaking: false, silent: 0, loud: 0, power: 0, shownAt: 0, tries: 0, paused: false, ended: false, said: {} });

/** The first `max` samples of an utterance as one array. */
function joined(h: Utterance, max: number): Float32Array {
  const n = Math.min(h.samples, max);
  const audio = new Float32Array(n);
  let at = 0;
  for (const c of h.chunks) { if (at >= n) break; const part = c.length > n - at ? c.subarray(0, n - at) : c; audio.set(part, at); at += part.length; }
  return audio;
}

/** What was heard, as it is printed with a stop: one line, cut short. */
const quoted = (t: string): string => { const one = t.replace(/\s+/g, ' ').trim(); return `"${one.length > 60 ? `${one.slice(0, 59).trimEnd()}…` : one}"`; };
const heardNote = (t: string): string => `heard ${quoted(t)}`;

/** A run that did not end with Done: the person's own words, how and after how long it ended, and the calls it had made. */
export interface CutRun { request: string; ms: number; how: 'stopped' | 'timed out' | 'failed'; calls: CallRec[]; at: number }

/** "computer.screenshot, batch x3": each distinct tool.action once, in the order first made. Identifiers only: a name is the agent's own text. */
function callNames(calls: CallRec[]): string {
  const seen = new Map<string, number>();
  for (const c of calls) {
    if (!FIELD_NAME.test(c.tool)) continue;
    const name = c.action && FIELD_NAME.test(c.action) ? `${c.tool}.${c.action}` : c.tool;
    seen.set(name, (seen.get(name) ?? 0) + 1);
  }
  const names = [...seen].map(([n, k]) => (k > 1 ? `${n} x${k}` : n));
  if (!names.length) return 'nothing';
  return names.length > MAX_CUT_CALLS ? `${names.slice(0, MAX_CUT_CALLS).join(', ')}, and ${names.length - MAX_CUT_CALLS} more` : names.join(', ');
}

/**
 * What the agent is told, in front of the next request, about runs that did not finish: it starts that request with no memory
 * of them. Only the person's own words, how each run ended, and the names of the tools it called. Never the agent's reply and
 * never a tool result: both can hold screen text, and in the user message that would pass for the person's words. A run older
 * than a conversation is kept (ROTATE_AFTER_MS) is left out. '' when there is nothing to tell.
 */
export function recapLine(cut: CutRun[], now: number): string {
  const runs = cut.filter(c => now - c.at <= ROTATE_AFTER_MS);
  const how = (c: CutRun): string => (c.how === 'stopped' ? 'the person stopped it' : c.how === 'timed out' ? 'it ran out of time' : 'it failed');
  const said = (c: CutRun): string => { const t = c.request.split('\n')[0].replace(/\s+/g, ' ').trim(); return t.length > MAX_CUT_REQUEST_CHARS ? `${t.slice(0, MAX_CUT_REQUEST_CHARS - 1).trimEnd()}…` : t; };
  const line = (): string => `(For context, not a request. Before this, you were asked the following and did not finish, and you no longer remember it: ${
    runs.map(c => `"${said(c)}" (${how(c)} after ${Math.round(c.ms / 1000)} s; it had called: ${callNames(c.calls)})`).join('; ')}. Do not start it again unless asked.)`;
  while (runs.length > 1 && line().length > MAX_CUT_CHARS) runs.shift();   // the oldest goes first
  return runs.length ? line() : '';
}

/** An instant command's "Opened Paint." as it is kept for the agent: "opened Paint". */
const noted = (done: string): string => done.replace(/\.$/, '').replace(/^./, c => c.toLowerCase());

/** What the agent is told in front of the rest of "open Paint and draw a horse": "Paint is open." From the matcher's own words, never from a tool result. */
function openNote(cmd: InstantCommand): string {
  const name = cmd.done.replace(/^(?:Opened|Switched to) /, '').replace(/\.$/, '');
  return cmd.call.args.action === 'focus' ? `${name} is in front.` : `${name} is open.`;
}

function rms(c: Float32Array): number {
  let sum = 0;
  for (let i = 0; i < c.length; i++) sum += c[i] * c[i];
  return c.length ? Math.sqrt(sum / c.length) : 0;
}

const seconds = (ms: number) => `${(Math.max(0, ms) / 1000).toFixed(1)} s`;

/** Said after an answer that is waiting for its end: send it as it is. */
const SEND_NOW = /^(?:send(?: it| that)?|that's it|that is it|that's all|that is all)[.!]?$/i;
/** What was already heard of an answer, and what was said next, as one text. */
const joinAnswer = (before: string | undefined, more: string): string => (before ? `${before} ${more}` : more);

/**
 * The whole final reply on one line (newlines become spaces): the result is usually the first sentence, not the last line.
 * A reply over MAX_REPLY_CHARS ends on a whole word and "…": never in the middle of a word.
 */
export const MAX_REPLY_CHARS = 300;
export function wholeReply(t: string): string {
  const one = t.split('\n').map(l => l.trim()).filter(Boolean).join(' ');
  if (!one) return '(no reply)';
  if (one.length <= MAX_REPLY_CHARS) return one;
  const head = one.slice(0, MAX_REPLY_CHARS - 1);
  const at = head.lastIndexOf(' ');
  return `${(at >= MAX_REPLY_CHARS / 2 ? head.slice(0, at) : head).replace(/[\s,;:]+$/, '')}…`;
}

function lastLine(t: string): string {
  return t.split('\n').map(l => l.trim()).filter(Boolean).pop() ?? '(no reply)';
}
