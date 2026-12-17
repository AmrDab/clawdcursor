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

/**
 * Was the wake phrase said, anywhere in these few seconds of speech? The spotter heard something like it; this is the second
 * opinion, from the transcriber. Looser than stripWake (which wants the phrase at the start): the audio has some lead-in, and
 * a transcriber writes "hey realtime" as "in real time", "hey real-time", "hey ritan" and the like.
 */
export function saidWakePhrase(text: string): boolean {
  return /\b(?:(?:hey|hay|hi|okay|ok|a)[\s,.!-]+)?(?:in[\s-]+)?(?:real|reel|rio)[\s-]?(?:time|tine|tyme|thyme)\b|\b(?:hey|hay|hi|okay|ok|a)[\s,.!-]+(?:ri|rye|rai|ray|re)[\s-]?(?:tan|ten|tin|tun)\b|\b(?:hey|hay|hi|ok|okay)[\s,.!-]+(?:realty|reality|realtor)\b/i.test(text);
}

/** One filler, or one yes or no, and nothing else: what a person says to themselves, or to someone else, after the mic opened for them. */
const LONE = new Set(['um', 'umm', 'uh', 'uhh', 'uhm', 'erm', 'hmm', 'mm', 'mhm', 'ah', 'oh', 'huh', 'okay', 'ok', 'so', 'well', 'right', 'alright', 'great', 'now', 'hey', 'hi', 'yes', 'yeah', 'yep', 'yup', 'no', 'nope', 'sure', 'thanks', 'thank you']);
export function isLoneWord(text: string): boolean {
  return LONE.has(text.toLowerCase().replace(/[^a-z' ]+/g, ' ').replace(/\s+/g, ' ').trim());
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
  /** One finished a moment ago (not one still running: then only a clear instruction counts, the room is full of other talk): a short remark may be about it. */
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

/** How a card's own option is worded, to find "the yes one" among its choices. Not what the person may say. */
const LABEL_YES = new Set(['yes', 'yeah', 'approve', 'confirm', 'allow', 'continue', 'proceed', 'send', 'accept', 'ok', 'okay', 'keep']);
const LABEL_NO = new Set(['no', 'cancel', 'decline', 'reject', 'skip', 'discard', 'deny', 'abort', "don't", 'dont', 'stop']);
/** What may be said to answer: short and clear only (owner, 2026-12-16): background talk must never approve anything. */
const NEUTRAL = new Set(['it', 'that', 'this', 'them', 'now', 'thanks', 'thank', 'you', 'please']);
export const MAX_ANSWER_WORDS = 4;
const SAID_YES = /^(?:(?:yes|yeah|yep|yup|approve|confirm|go ahead|do) ?)+$/;
const SAID_NO = /^(?:no|nope|cancel|don't|dont|do not)(?: [a-z']+){0,2}$/;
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
 * The person's spoken answer to a card, or null when it is not clearly one. Only 1 to 4 words count: yes (yes, yeah, yep, yup,
 * approve, confirm, go ahead, do it), no (no, nope, cancel, don't), or a choice by its number or name. A bare "yes" approves
 * whatever the card is (owner's choice); on a card with choices it picks the affirmative one. Longer speech is ignored, except
 * a typed-style reply to a card with a text box, which counts only while the hotkey is held (`held`).
 */
export function matchCard(text: string, card: CardInfo, held = false): CardAnswer | null {
  const t = norm(text);
  if (!t) return null;
  const words = t.split(' ');
  const reply = card.input && held ? { reply: text.trim() } : null;
  if (words.length > MAX_ANSWER_WORDS) return reply;
  const core = words.filter(w => !NEUTRAL.has(w)).join(' ');
  const yes = core !== '' && SAID_YES.test(core) && (core !== 'do' || /\bdo it\b/.test(t));
  const no = !yes && SAID_NO.test(core);
  const choices = card.choices;
  if (choices?.length) {
    const at = ordinal(t);
    if (at >= 0 && at < choices.length) return { choice: at };
    // the option named: all of its significant words spoken, or the spoken words all inside one option
    const spoken = sig(t);
    const hits = choices.map((c, i) => ({ i, cs: sig(c) })).filter(({ cs }) => spoken.length && cs.length && (cs.every(w => spoken.includes(w)) || spoken.every(w => cs.includes(w))));
    if (hits.length === 1 && !yes && !no) return { choice: hits[0].i };
    const best = choices.map((c, i) => ({ i, n: sig(c).filter(w => spoken.includes(w)).length })).sort((a, b) => b.n - a.n);
    if (best[0] && best[0].n > 0 && best[0].n > (best[1]?.n ?? 0) && !yes && !no) return { choice: best[0].i };
    if (yes || no) {
      const first = choices.map(c => norm(c).split(' ')[0]);
      const found = first.findIndex(w => (yes ? LABEL_YES : LABEL_NO).has(w));
      if (found >= 0) return { choice: found };
      if (choices.length === 2) return { choice: yes ? 0 : 1 };
    }
    return reply;
  }
  if (yes) return { resume: true };
  if (no) return { end: true };
  return reply;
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
