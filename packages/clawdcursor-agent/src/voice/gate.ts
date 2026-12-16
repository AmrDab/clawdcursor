/**
 * What hands-free realtime does with what it hears: cheap, local and conservative. Nothing here calls a model. Hands-free
 * hears everything said near the microphone (a call, a video, a song), so a transcript is acted on only when it is clearly
 * for realtime; anything else makes it go dormant instead of sending it to the agent.
 *
 * Held push-to-talk is not gated: the person pressed the key, so it was for realtime.
 */
import { matchInstant, matchMedia } from './instant';
import type { CardInfo, CardAnswer } from './link';

const norm = (t: string): string => t.toLowerCase().replace(/[^\p{L}\p{N}\s']/gu, ' ').replace(/\s+/g, ' ').trim();

/** "hey realtime" (or "hey real time") at the start of what was heard: taken off; true when it was there. */
export function stripWake(text: string): { text: string; woke: boolean } {
  // "in real time." and "real time," are how a transcriber often writes "hey realtime"; those two count only before a comma or period.
  const m = /^\s*(?:(?:hey|hay|hi|okay|ok)[\s,.!-]+real[\s-]?time\b|(?:in\s+)?real[\s-]?time(?=\s*[,.]))[\s,.!:-]*/i.exec(text);
  return m ? { text: text.slice(m[0].length).trim(), woke: true } : { text, woke: false };
}

/** Verbs that start an instruction. */
const IMPERATIVES = new Set([
  'open', 'close', 'launch', 'start', 'quit', 'exit', 'switch', 'focus', 'minimize', 'maximize', 'show', 'hide', 'go', 'navigate', 'scroll',
  'type', 'write', 'draft', 'compose', 'fill', 'enter', 'press', 'click', 'select', 'copy', 'paste', 'cut', 'undo', 'redo', 'save', 'print',
  'search', 'find', 'look', 'google', 'check', 'read', 'tell', 'list', 'summarize', 'summarise', 'translate', 'explain', 'describe',
  'send', 'reply', 'forward', 'email', 'message', 'text', 'call', 'schedule', 'remind', 'set', 'add', 'create', 'make', 'build', 'new', 'draw', 'take', 'capture',
  'play', 'pause', 'resume', 'skip', 'mute', 'unmute', 'turn', 'raise', 'lower', 'increase', 'decrease', 'download', 'install', 'upload', 'share',
  'delete', 'remove', 'rename', 'move', 'drag', 'sort', 'filter', 'refresh', 'reload', 'zoom', 'bookmark', 'order', 'book', 'buy', 'pay', 'run', 'stop', 'cancel',
  'let', 'give', 'bring', 'put', 'get', 'pull', 'fix', 'change', 'edit', 'update', 'use', 'try', 'help', 'can', 'could', 'would', 'will', 'please', 'now',
]);
/** Starts of a question put to realtime. */
const QUESTIONS = new Set(['what', "what's", 'whats', 'when', 'where', 'who', 'which', 'how', "how's", 'why', 'is', 'are', 'does', 'do', 'did', 'am']);
/** Words that make a short remark a follow-up to the last task. */
const FOLLOW = new Set(['it', 'that', 'this', 'those', 'them', 'these', 'again', 'also', 'and', 'then', 'but', 'instead', 'now', 'next', 'the', 'more', 'less', 'another', 'bigger', 'smaller', 'larger', 'louder', 'quieter', 'faster', 'slower', 'actually', 'no', 'yes']);

export const MAX_INSTRUCTION_WORDS = 25;
export const MAX_FOLLOW_WORDS = 10;
const FILLER = /^(?:(?:hey|ok|okay|um+|uh+|uhm|erm|alright|great|so|well|and|please|kindly)\s+)+/;

export interface GateContext {
  /** An agent request is running, or one finished a moment ago: a short remark may be about it. */
  followUp: boolean;
}

/** Is this transcript, heard hands-free, clearly an instruction for realtime? */
export function isInstruction(text: string, ctx: GateContext): boolean {
  const t = norm(text);
  const words = t.split(' ').filter(Boolean);
  if (!words.length) return false;
  if (matchInstant(text) || matchMedia(text)) return true;
  if (words.length > MAX_INSTRUCTION_WORDS) return false;
  const body = t.replace(FILLER, '');
  const first = body.split(' ')[0];
  if (IMPERATIVES.has(first) || QUESTIONS.has(first)) return true;
  if (ctx.followUp && words.length <= MAX_FOLLOW_WORDS && (FOLLOW.has(first) || IMPERATIVES.has(first))) return true;
  return false;
}

// ── answering a card ──

const YES = new Set(['yes', 'yeah', 'yep', 'yup', 'sure', 'ok', 'okay', 'correct', 'approve', 'approved', 'confirm', 'proceed', 'continue', 'accept', 'allow', 'send', 'go', 'do', 'done', 'right', 'fine', 'absolutely', 'please', 'ahead', 'sounds', 'good', 'looks', 'for']);
const NO = new Set(['no', 'nope', 'nah', 'cancel', 'decline', 'reject', 'skip', 'never', 'stop', "don't", 'dont', 'discard', 'deny', 'abort', 'wrong']);
const NEUTRAL = new Set(['it', 'that', 'this', 'them', 'now', 'thanks', 'thank', 'you']);
/** "the second one", "third", "number 2", "option three": an ordinal word, or a bare number only as the whole answer. */
const ORDINAL_WORDS = ['first|1st', 'second|2nd', 'third|3rd', 'fourth|4th', 'fifth|5th', 'sixth|6th'];
const NUMBER_WORDS = ['one|1', 'two|2', 'three|3', 'four|4', 'five|5', 'six|6'];
function ordinal(t: string): number {
  for (let i = 0; i < 6; i++) if (new RegExp(`\\b(?:${ORDINAL_WORDS[i]})\\b`).test(t)) return i;
  for (let i = 0; i < 6; i++) if (new RegExp(`^(?:(?:number|option|choice|the) )?(?:${NUMBER_WORDS[i]})(?: please)?$`).test(t)) return i;
  return -1;
}
const STOPWORDS = new Set(['the', 'a', 'an', 'to', 'of', 'and', 'it', 'i', 'my', 'me', 'one', 'please', 'that', 'this', 'for', 'on', 'in']);
const sig = (t: string): string[] => norm(t).split(' ').filter(w => w && !STOPWORDS.has(w));

/**
 * The person's spoken answer to a card, or null when it is not clearly one. A bare "yes" approves, whatever the card is
 * (the owner's choice, 2026-12-16): on a card with choices it picks the affirmative one.
 */
export function matchCard(text: string, card: CardInfo): CardAnswer | null {
  const t = norm(text);
  if (!t) return null;
  const words = t.split(' ');
  const core = words.filter(w => !NEUTRAL.has(w));
  const yes = (core.length > 0 && core.every(w => YES.has(w))) || /^(?:go ahead|do it|send it|that's right|thats right|sounds good|looks good|go for it)$/.test(t);
  const no = words[0] !== undefined && (NO.has(words[0]) && words.length <= 3 || /^(?:do not|don't|dont) /.test(t));
  const choices = card.choices;
  if (choices?.length) {
    // "the second one", "number 2", "option three": only when the words are mostly the ordinal
    const at = words.length <= 4 ? ordinal(t) : -1;
    if (at >= 0 && at < choices.length) return { choice: at };
    // the option named: all of its significant words spoken, or the spoken words all inside one option
    const spoken = sig(t);
    const hits = choices.map((c, i) => ({ i, cs: sig(c) })).filter(({ cs }) => spoken.length && cs.length && (cs.every(w => spoken.includes(w)) || spoken.every(w => cs.includes(w))));
    if (hits.length === 1) return { choice: hits[0].i };
    const best = choices.map((c, i) => ({ i, n: sig(c).filter(w => spoken.includes(w)).length })).sort((a, b) => b.n - a.n);
    if (best[0] && best[0].n > 0 && best[0].n > (best[1]?.n ?? 0) && !yes && !no) return { choice: best[0].i };
    if (yes || no) {
      const words0 = choices.map(c => norm(c).split(' ')[0]);
      const at = words0.findIndex(w => (yes ? YES : NO).has(w));
      if (at >= 0) return { choice: at };
      if (choices.length === 2) return { choice: yes ? 0 : 1 };
    }
    return card.input ? { reply: text.trim() } : null;
  }
  if (yes) return { resume: true };
  if (no) return { end: true };
  return card.input ? { reply: text.trim() } : null;
}

/** Wording for the line printed when a card is answered. */
export function describeAnswer(a: CardAnswer, card: CardInfo): string {
  if ('choice' in a) return card.choices?.[a.choice] ?? `option ${a.choice + 1}`;
  if ('reply' in a) return a.reply;
  return 'resume' in a ? 'yes' : 'no';
}

/** A request that starts media playing: after it, realtime goes dormant so what plays is not mistaken for speech. */
export function startsMedia(text: string): boolean {
  const t = norm(text).replace(FILLER, '');
  return /^(?:play|put on|queue up|start playing|listen to|resume playing|resume the (?:music|song|video))\b/.test(t) && !/^play (?:pause|\/)/.test(t);
}
