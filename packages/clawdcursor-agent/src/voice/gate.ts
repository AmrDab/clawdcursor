/**
 * What hands-free realtime does with what it hears: cheap, local and conservative. Nothing here calls a model. Hands-free
 * hears everything said near the microphone (a call, a video, a song), so a transcript is acted on only when it is clearly
 * for realtime; anything else makes it go dormant instead of sending it to the agent.
 *
 * Held push-to-talk is not gated: the person pressed the key, so it was for realtime.
 */
import { afterReaction, hasNever, matchInstant, matchMedia, type InstantCommand } from './instant';
import type { CardInfo, CardAnswer } from './link';

const norm = (t: string): string => t.toLowerCase().replace(/[^\p{L}\p{N}\s']/gu, ' ').replace(/\s+/g, ' ').trim();

/** Words a transcriber puts before the phrase that mean nothing. */
const WAKE_FILLERS = new Set(['um', 'uh', 'uhm', 'erm', 'so', 'well', 'and', 'oh', 'alright', 'all', 'right']);
/** The word that calls: "hey", and what a transcriber hears in its place. */
const WAKE_CALLS = new Set(['hey', 'hay', 'hi', 'ay', 'a', 'okay', 'ok', 'hello']);
/** "realtime" as one word, as it is mis-heard (one letter off, or a spelling of the same sound), and "ritan". */
const WAKE_ONE = new Set(['realtime', 'reeltime', 'realtine', 'realtyme', 'realtim', 'ritan', 'rytan', 'ritin', 'rytin', 'rietan', 'ryetan', 'rightan', 'rittan']);
/** The first word of "real time" said as two, and the second. "rio" is here on purpose: see matchWake. */
const WAKE_FIRST = new Set(['real', 'reel', 'rio']);
const WAKE_SECOND = new Set(['time', 'tine', 'tyme', 'thyme']);

/** "heyrealtime", "hirealtime", "hayrealtime": the calling word and the name run together with no gap (a transcriber writes it as one word). */
const JOINED_CALLS = ['hey', 'hay', 'hi', 'okay', 'ok', 'hello'];
function joinedCall(w: string): boolean {
  return JOINED_CALLS.some(c => w.startsWith(c) && WAKE_ONE.has(w.slice(c.length)));
}

/**
 * Is this the start of what was said "hey realtime"? Pure: the transcriber's text in, the phrase off the front and what
 * followed it out. The product is called by its name, and a transcriber writes that as "hey realtime", "hey real time",
 * "hey real-time", "A real time", "in real time", "hey Ritan".
 *
 *   - With a calling word first (hey, hay, hi, okay, a ...): the name follows (one word or two) and anything may come after
 *     it: "hey realtime open paint" wakes and the request is "open paint".
 *   - Without one ("In real time.", "Real time,", "Ritan"): only when nothing follows or the name ends a sentence or clause
 *     ("In real time. Open paint"): "real time data is late" is speech about something else. What follows then comes back with
 *     called=false, and the caller sends it on only if it is a clear instruction by itself.
 *   - "Hey Rio time" is taken (the transcriber did write it for "hey real time"), but not across a comma ("Hey Rio, time to
 *     go"), and "rio" is only accepted as the first of the two words, after "hey". Not taken: "hey there", "hey Ryan",
 *     "hey Rita" (a name), "it's time", "in real life".
 * The cost of a wrong match: realtime says Listening and waits 45 s, and the next thing said goes through the usual checks.
 * A short reaction in front of the phrase ("Perfect. Hey realtime, ...") does not hide it (instant.ts afterReaction).
 */
export function matchWake(text: string): { woke: boolean; rest: string; called: boolean } {
  const m = wakeAt(text);
  if (m.woke) return m;
  const said = afterReaction(text, WAKE_CALLS);
  const after = said === text ? m : wakeAt(said);
  return after.woke ? after : m;
}
function wakeAt(text: string): { woke: boolean; rest: string; called: boolean } {
  const toks = text.replace(/(\p{L})-(\p{L})/gu, '$1 $2').trim().split(/\s+/).filter(Boolean)
    .map(raw => ({ w: raw.toLowerCase().replace(/[^\p{L}\p{N}']/gu, ''), stop: /[,.!?;:]$/.test(raw), raw }));
  let i = 0;
  while (i < toks.length && WAKE_FILLERS.has(toks[i].w)) i++;
  const rest = (n: number) => toks.slice(n).map(t => t.raw).join(' ').replace(/^[\s,.!?;:-]+/, '').trim();
  const no = { woke: false, rest: text, called: false };
  if (i < toks.length && joinedCall(toks[i].w)) return { woke: true, rest: rest(i + 1), called: true };
  const called = i < toks.length && WAKE_CALLS.has(toks[i].w);
  const start = called ? i + 1 : i;
  const bareIn = !called && toks[start]?.w === 'in' && !toks[start].stop;   // "in real time"
  const at = bareIn ? start + 1 : start;
  const one = toks[at]?.w;
  if (one && WAKE_ONE.has(one)) {
    const n = at + 1;
    return called || n >= toks.length || toks[n - 1].stop ? { woke: true, rest: rest(n), called } : no;
  }
  const two = toks[at + 1]?.w;
  if (one && two && !toks[at].stop && WAKE_ONE.has(one + two)) {   // "Rye-tan", "real-time" written as two words
    const n = at + 2;
    return called || n >= toks.length || toks[n - 1].stop ? { woke: true, rest: rest(n), called } : no;
  }
  if (one && two && WAKE_FIRST.has(one) && !toks[at].stop && WAKE_SECOND.has(two)) {
    if (one === 'rio' && !called) return no;
    const n = at + 2;
    return called || n >= toks.length || toks[n - 1].stop ? { woke: true, rest: rest(n), called } : no;
  }
  return no;
}

/** "hey realtime" (or a mis-hearing of it) at the start of what was heard: taken off; true when it was there. */
export function stripWake(text: string): { text: string; woke: boolean } {
  const m = matchWake(text);
  return m.woke ? { text: m.rest, woke: true } : { text, woke: false };
}

/** One filler, conjunction, yes or no, and nothing else: what a person says to themselves, or to someone else, after the mic opened for them. */
const LONE = new Set(['um', 'umm', 'uh', 'uhh', 'uhm', 'erm', 'hmm', 'mm', 'mhm', 'ah', 'oh', 'huh', 'okay', 'ok', 'so', 'well', 'right', 'alright', 'great', 'now', 'hey', 'hi', 'yes', 'yeah', 'yep', 'yup', 'no', 'nope', 'sure', 'thanks', 'thank you',
  'er', 'eh', 'and', 'but', 'or', 'then']);   // a conjunction alone is the start of a sentence that was cut, never a request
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
/** The speaker about themselves ("can I go ahead?", "could we leave now", "let me think"): said to someone in the room, or to oneself, never a request to realtime. */
const SELF = /^(?:(?:can|could|would|will|should|may|might|shall) (?:i|we)|let me)\b/;
/**
 * A question put to realtime itself, about what it just did or said ("what do you mean ...", "why did you ...", "what took you
 * so long", "can you hear me"): a question word with "you" within its first four words. Right after a reply it is for realtime
 * at any length; talk between people in the room does not get there, because it is only asked in the follow-up window.
 */
const TO_YOU = /^(?:what|what's|whats|why|how|how's|when|where|who|which|did|didn't|do|don't|does|can|can't|could|couldn't|are|aren't|were|have|haven't|will|would|is)(?: [\p{L}']+){0,2} (?:you|you're|your|you've|you'd)\b/u;

export interface GateContext {
  /** One finished a moment ago (not one still running: then only a clear instruction counts, the room is full of other talk): a short remark may be about it. */
  followUp: boolean;
}

/**
 * Is this transcript, heard hands-free, clearly an instruction for realtime? A short reaction or reply in front of it
 * ("Perfect. Now add another one.", "Looks good, close it") is set aside and the rest is judged (instant.ts afterReaction).
 */
export function isInstruction(text: string, ctx: GateContext): boolean {
  if (instructs(text, ctx)) return true;
  const said = afterReaction(text, IMPERATIVES);
  return said !== text && instructs(said, ctx);
}
function instructs(text: string, ctx: GateContext): boolean {
  const t = norm(text);
  const words = t.split(' ').filter(Boolean);
  if (!words.length) return false;
  if (matchInstant(text) || matchMedia(text)) return true;
  const body = t.replace(FILLER, '');
  const first = body.split(' ')[0];
  if (SELF.test(body)) return false;
  if (ctx.followUp && TO_YOU.test(body)) return true;   // a long one too: "what do you mean you couldn't ..." runs past 25 words
  if (words.length > MAX_INSTRUCTION_WORDS) return false;
  if (IMPERATIVES.has(first) || QUESTIONS.has(first)) return true;
  if (ctx.followUp && words.length <= MAX_FOLLOW_WORDS && (FOLLOW.has(first) || IMPERATIVES.has(first))) return true;
  return false;
}

// ── speech while a request is running ──

/** Fillers in front of a remark, without "and": here "and" is what makes it an addition. */
const LEAD_IN = /^(?:(?:um+|uh+|uhm|erm|ok|okay|alright|so|well|great|hey) )+/;
/** Starts of a remark that adds to the task under way ("and then save it", "also ...", "after that ..."): it waits its turn. */
const ADD_ON = /^(?:and then|and also|and after that|and|then|also|plus|next|after that|afterwards|(?:when|once) (?:you are|you're|that is|that's|it is|it's) (?:done|finished))(?: |$)/;
/** A change of mind in front of the new instruction ("no, open Notepad", "wait, actually ..."). */
const CHANGE = /^(?:(?:no|nope|wait|hold on|actually|never mind|nevermind|scratch that|sorry|instead)(?: |$))+/;
/** Words that point back at the task under way. Such an instruction needs that conversation, which a stop ends: it is queued. */
const REFERS_BACK = /\b(?:it|it's|its|that|that's|this|them|those|these|again|too|same)\b/;
/** Words that also start a great deal of talk between people ("look, ...", "tell me about it", "give me a second"): never enough to stop work. */
const SOFT = new Set(['can', 'could', 'would', 'will', 'please', 'now', 'let', 'give', 'bring', 'put', 'get', 'look', 'tell', 'take', 'try', 'help', 'call']);
/** Words that make a question one put to realtime, not to someone in the room. */
const TO_REALTIME = /\b(?:you|your|yours|you're|you'll)\b/;
/** "do it", "do that again": "do" as a command, not as the start of a question. */
const DO_COMMAND = /^do (?:it|that|this|them|those|these|the same)\b/;
export const MIN_INTERRUPT_WORDS = 2;

/**
 * What hands-free speech means while a request is running (the wake phrase and the stop words are handled before this):
 *   - 'interrupt': a new instruction that stands on its own, two words or more, starting with a command verb ("open Notepad
 *     instead", "no, search for flights to Rome"). The running request is stopped and this one runs.
 *   - 'queue': an addition ("and then save it", "also ..."), an instruction about the task under way ("make it bigger"), or
 *     one that starts with a word people also say to each other ("can you ...", "look ...", "tell ..."). It runs after the
 *     request that is running, as before. A media command is here too: it is pressed at once and the work goes on. A question
 *     (its first word is a question word: "is", "does", "what", "how" ...) is queued only when it is put to realtime: it says
 *     you, your, yours, you're or you'll ("are you done?"), or it is an addition ("and then is it saved?").
 *   - 'ignore': anything else, and any other question ("Is she?", "Is it done?"). Talk in the room neither stops the work nor
 *     waits in the queue. Ignoring a question is cheap (the person sees Done and can ask then); queueing one that was not for
 *     realtime runs a request nobody made.
 * Stopping is the costly mistake (the work and its conversation are lost), so it asks for more than queueing does.
 * `addressed`: the sentence is known to be for realtime (its start stopped the work), so a question in it needs no "you".
 * A short reaction or reply in front ("Perfect. Now make it red.") is set aside, as in isInstruction, and the rest is judged.
 */
export function whileRunning(text: string, addressed = false): 'interrupt' | 'queue' | 'ignore' {
  const whole = running(text, addressed);
  const said = afterReaction(text, IMPERATIVES);
  return whole === 'ignore' && said !== text ? running(said, addressed) : whole;
}
function running(text: string, addressed: boolean): 'interrupt' | 'queue' | 'ignore' {
  if (matchMedia(text)) return 'queue';
  const t = norm(text).replace(LEAD_IN, '');
  const body = t.replace(ADD_ON, '');
  const rest = body.replace(CHANGE, '');
  if (!rest || !isInstruction(rest, { followUp: false })) return 'ignore';
  if (body !== t) return 'queue';
  const said = rest.replace(FILLER, '');
  const words = said.split(' ');
  if (!addressed && QUESTIONS.has(words[0]) && !DO_COMMAND.test(said) && !TO_REALTIME.test(rest)) return 'ignore';
  if (REFERS_BACK.test(rest)) return 'queue';
  if (matchInstant(rest)) return 'interrupt';
  return words.length >= MIN_INTERRUPT_WORDS && IMPERATIVES.has(words[0]) && !SOFT.has(words[0]) ? 'interrupt' : 'queue';
}

// ── a request that starts by opening an app ──

/** The only commands that may run before the rest of the sentence: they open or show something and change nothing. */
const LEAD_ACTIONS = new Set(['open_app', 'open_url', 'focus']);
/** Where the first clause ends: "and", "then", "and then" (after a comma or not), or a comma or full stop with more after it. */
const LEAD_CUT = /(?:[,;.!?]\s+|\s+)(?:and\s+then|and|then)\b[\s,]*|[,;.!?]\s+/i;
const LEAD_FILLER = /^(?:(?:okay|ok|so|alright|well|great|now|hey|um+|uh+|uhm|erm)\b[\s,.!]+)+/i;

/**
 * "Open Paint and draw a horse": the open, switch-to or go-to command the request starts with, and what follows it ("draw a
 * horse"; '' when nothing does). Null when it does not start with one, and when what follows is not an instruction of its own
 * ("open Word and Excel") or is about sending, deleting or paying (instant.ts): the whole request then goes to the agent.
 * `anyRest`: only the first clause is judged (to compare it with the one already run from the start of the sentence).
 */
export function leadOpen(text: string, anyRest = false): { cmd: InstantCommand; rest: string } | null {
  const t = afterReaction(text.trim().replace(LEAD_FILLER, '')).replace(LEAD_FILLER, '');   // "Perfect. Now open Paint and draw a horse"
  const m = LEAD_CUT.exec(t);
  if (!m) return null;
  const cmd = matchInstant(t.slice(0, m.index));
  if (!cmd || cmd.call.tool !== 'window' || !LEAD_ACTIONS.has(String(cmd.call.args.action))) return null;
  const rest = t.slice(m.index + m[0].length).trim();
  if (!anyRest && rest && (hasNever(rest) || !isInstruction(rest, { followUp: false }))) return null;
  return { cmd, rest };
}

/** Words a sentence cannot end on: an article, a preposition that needs its object, a conjunction, a possessive, a filler. */
const DANGLING = new Set(['a', 'an', 'the', 'of', 'to', 'for', 'with', 'from', 'into', 'onto', 'about', 'between', 'than', 'and', 'or', 'but', 'because', 'if', 'my', 'your', 'our', 'their', 'um', 'uh', 'er', 'erm', 'uhm']);

/** Does the text plainly stop mid-sentence ("what kind of", "open the", "wait,")? Pure; conservative: "in", "it", "now" and the like can end a complete request. */
export function seemsIncomplete(text: string): boolean {
  const t = text.trim();
  if (/[?!]$/.test(t)) return false;
  if (/(?:[,;:\-–—…]|\.\.\.)$/.test(t)) return true;
  const last = t.replace(/[.\s]+$/, '').split(/\s+/).pop()!.toLowerCase().replace(/^["'“‘]+|["'”’]+$/g, '');
  return DANGLING.has(last);
}

// ── answering a card ──

/** How a card's own option is worded, to find "the yes one" among its choices. Not what the person may say. */
const LABEL_YES = new Set(['yes', 'yeah', 'approve', 'confirm', 'allow', 'continue', 'proceed', 'send', 'accept', 'ok', 'okay', 'keep']);
const LABEL_NO = new Set(['no', 'cancel', 'decline', 'reject', 'skip', 'discard', 'deny', 'abort', "don't", 'dont', 'stop']);
/** A yes, a no or a number is short and clear (owner, 2026-12-16): background talk must never approve anything. */
const NEUTRAL = new Set(['it', 'that', 'this', 'them', 'now', 'thanks', 'thank', 'you', 'please']);
export const MAX_ANSWER_WORDS = 4;
const SAID_YES = /^(?:(?:yes|yeah|yep|yup|approve|confirm|go ahead|do) ?)+$/;
const SAID_NO = /^(?:no|nope|cancel|don't|dont|do not)(?: [a-z']+){0,2}$/;
/** "the second one", "third", "number 2", "option three", "the last one": an ordinal word, or a bare number only as the whole answer. */
const ORDINAL_WORDS = ['first|1st', 'second|2nd', 'third|3rd', 'fourth|4th', 'fifth|5th', 'sixth|6th'];
const NUMBER_WORDS = ['one|1', 'two|2', 'three|3', 'four|4', 'five|5', 'six|6'];
/** What may stand beside an ordinal word that picks an option; with any other word it is talk ("let me check first", "I'll go first"). */
const picks = (ord: string): RegExp => new RegExp(`^(?:(?:um|uh|okay|ok|yes|yeah|just|i want|i'll take|go with|go for|pick|take|choose|use|the|option|choice|number) )*(?:${ord})(?: (?:one|option|choice))?(?: (?:please|thanks))?$`);
function ordinal(t: string, count: number): number {
  for (let i = 0; i < 6; i++) if (picks(ORDINAL_WORDS[i]).test(t)) return i;
  for (let i = 0; i < 6; i++) if (new RegExp(`^(?:(?:number|option|choice|the) )?(?:${NUMBER_WORDS[i]})(?: please)?$`).test(t)) return i;
  return /^(?:the )?last(?: one| option| choice)?(?: please)?$/.test(t) ? count - 1 : -1;
}
const STOPWORDS = new Set(['the', 'a', 'an', 'to', 'of', 'and', 'it', 'i', 'my', 'me', 'one', 'please', 'that', 'this', 'for', 'on', 'in']);
const sig = (t: string): string[] => norm(t).split(' ').filter(w => w && !STOPWORDS.has(w));
/** Words that turn a sentence round ("not the blue one", "anything but the first"): an option named beside one is not picked. */
const NEGATION = /\b(?:no|not|don't|dont|never|except|but|instead|neither|nor|without|other|else)\b/;
/** Words said beside an option's own that still leave it the answer ("go with the blue one, I think"). */
const MAX_EXTRA_WORDS = 2;

/** One letter added, dropped or changed. */
function oneOff(a: string, b: string): boolean {
  if (Math.abs(a.length - b.length) > 1) return false;
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i++;
  const [x, y] = a.length === b.length ? [a.slice(i + 1), b.slice(i + 1)] : a.length > b.length ? [a.slice(i + 1), b.slice(i)] : [a.slice(i), b.slice(i + 1)];
  return x === y;
}
/** A word as a transcriber may write it: the same, a longer form of it ("canvas", "canvases"), or one letter off ("canvass"). Short words must be exact. */
const like = (a: string, b: string): boolean => a === b || (Math.min(a.length, b.length) >= 4 && (a.startsWith(b) || b.startsWith(a))) || (Math.min(a.length, b.length) >= 5 && oneOff(a, b));

/**
 * Which of the card's options was named, or -1. Exact words first, then near ones (`like`, and words run together or split:
 * "checker board" for "checkerboard"). An option counts when what was said is words of that option and no other's, or is
 * the whole option with at most MAX_EXTRA_WORDS more and nothing that turns it round ("not the blue one"). Several options
 * hold the words ("Blue", "Blue-gray"): only the one that IS what was said. An option that merely shares words is never
 * taken for the answer ("delete the old file" is not "Keep the old file").
 */
function namedChoice(t: string, choices: string[]): number {
  const spoken = sig(t);
  if (!spoken.length) return -1;
  const opts = choices.map((c, i) => ({ i, cs: sig(c) })).filter(o => o.cs.length);
  const negated = NEGATION.test(t);
  const said = spoken.join('');
  for (const near of [false, true]) {
    const has = (list: string[], w: string) => list.some(x => (near ? like(x, w) : x === w));
    const same = opts.filter(({ cs }) => cs.join('') === said || (near && said.length >= 5 && oneOff(cs.join(''), said)));
    if (same.length === 1) return same[0].i;
    const hits = opts.filter(({ cs }) => spoken.every(w => has(cs, w))
      || (!negated && spoken.length - cs.length <= MAX_EXTRA_WORDS && cs.every(w => has(spoken, w))));
    if (hits.length === 1) return hits[0].i;
    if (hits.length > 1) return -1;
  }
  return -1;
}

/**
 * The person's answer to a card, or null when it is not clearly one.
 *   - Yes (yes, yeah, yep, yup, approve, confirm, go ahead, do it), no (no, nope, cancel, don't) and a number ("the second
 *     one") count in 1 to 4 words only: "yes, but only the first one" is not a yes. A bare "yes" approves whatever the card
 *     is (owner's choice); on a card with choices it picks the affirmative one.
 *   - An option is picked by its name at any length, said exactly or nearly (namedChoice).
 *   - Anything else is the card's free reply, as it was said, when the card has a text box or options and `held` is true:
 *     the hotkey held, a typed line, or hands-free speech the session takes as an answer (session.ts answerCard). The agent
 *     reads it. A plain card (Resume / End task only) takes no free reply by voice. On a card with options, a lone yes or no
 *     that picks none of them ("sure", "okay", or "yes" where no option is the yes one) is a free reply too (isYesNo).
 * A line typed in the terminal (`typed`) may also be just "y" or "n"; said aloud, a lone letter is never an answer.
 */
export function matchCard(text: string, card: CardInfo, held = false, typed = false): CardAnswer | null {
  const t = norm(text);
  if (!t) return null;
  const words = t.split(' ');
  const choices = card.choices;
  const reply = held && (card.input || choices?.length) ? { reply: text.trim() } : null;
  const short = words.length <= MAX_ANSWER_WORDS;
  const core = words.filter(w => !NEUTRAL.has(w)).join(' ');
  const yes = short && core !== '' && (SAID_YES.test(core) || (typed && core === 'y')) && (core !== 'do' || /\bdo it\b/.test(t));
  const no = short && !yes && (SAID_NO.test(core) || (typed && core === 'n'));
  if (choices?.length) {
    const at = short ? ordinal(t, choices.length) : -1;
    if (at >= 0 && at < choices.length) return { choice: at };
    const named = yes || no ? -1 : namedChoice(t, choices);
    if (named >= 0) return { choice: named };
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

/** Fillers and joining words: said alone or together ("um, okay", "uh so"), they answer nothing. */
const ANSWER_FILLERS = new Set(['um', 'umm', 'uh', 'uhh', 'uhm', 'erm', 'er', 'eh', 'hmm', 'hm', 'mm', 'mhm', 'ah', 'oh', 'huh', 'okay', 'ok', 'so', 'well', 'right', 'alright', 'like', 'and', 'but', 'or', 'then', 'hey', 'hi']);
export function onlyFiller(text: string): boolean {
  const words = norm(text).split(' ').filter(Boolean);
  return words.every(w => ANSWER_FILLERS.has(w));
}

/**
 * A yes or a no and nothing else, fillers aside: "Sure.", "Uh, sure.", "okay", "yeah yeah", "nope". On a card with options
 * that names none of them it is still an answer: it goes to the agent as the card's free reply, and the agent reads it
 * (found live 2026-12-20: "Uh sure." on [Finished / Cancel] was refused). A filler alone ("um", "uh, so") is not one.
 */
const YES_NO = new Set(['yes', 'yeah', 'yep', 'yup', 'sure', 'okay', 'ok', 'no', 'nope']);
export function isYesNo(text: string): boolean {
  const words = norm(text).split(' ').filter(w => w && (YES_NO.has(w) || !ANSWER_FILLERS.has(w)));
  return words.length > 0 && words.length <= MAX_ANSWER_WORDS && words.every(w => YES_NO.has(w));
}

/** What a card says when its yes is hard to take back: sending, publishing, deleting, paying (English words, as the lists above). */
const HARD_TO_UNDO = /\b(?:send|sends|sending|e ?mail|reply|forward|post|publish|share|submit|delete|deleting|remove|erase|discard|overwrite|uninstall|trash|unsaved|without saving|pay|paying|payment|buy|purchase|order|check ?out|book|transfer|donate|subscribe)\b/;
/** Does the message ask for a yes ("Send it to Dana?"), not only for words ("What should I send?", "Type the text to send.")? */
const asksForYes = (message: string): boolean => (message.match(/[^.?!\n]+\?/g) ?? []).some(q => !/\b(?:what|what's|which|who|whom|where|when|how|why)\b/.test(norm(q)));
/** A word of agreement in a sentence, unless it is turned round ("not sure", "don't do it"). */
const AGREES = /(?<!\b(?:not|don't|dont|never) )\b(?:yes|yeah|yea|yep|yup|sure|ok|okay|alright|definitely|absolutely|go ahead|go for it|do it|sounds good|approved?|confirm(?:ed)?)\b/;
/** The options that are the way out: "No, don't", "Cancel", "Keep it", "Not yet". ("Discard" is the act itself.) */
const WAY_OUT = new Set([...LABEL_NO, 'keep', 'not', 'never']);
WAY_OUT.delete('discard');
/** Is this answer the card's yes: Resume, or the option that does it ("Yes, send it", "Delete 14 files")? */
export function goesAhead(a: CardAnswer | null | undefined, card: CardInfo): boolean {
  if (!a || !('choice' in a)) return !!a && 'resume' in a;
  const t = norm(card.choices?.[a.choice] ?? ''), first = t.split(' ')[0];
  return !WAY_OUT.has(first) && (LABEL_YES.has(first) || HARD_TO_UNDO.test(t));
}
/** Words that add nothing to a yes ("yes, that's fine, go ahead"). */
const YES_TALK = new Set(['yes', 'yeah', 'yea', 'yep', 'yup', 'sure', 'definitely', 'absolutely', 'approve', 'approved', 'confirm', 'confirmed', 'go', 'ahead', 'do', 'sounds', 'looks', 'good', 'great', 'perfect', 'fine', 'correct', 'course', "that's", 'is', 'am', ...ANSWER_FILLERS, ...NEUTRAL]);
YES_TALK.delete('but');   // "yes, but ..." is a condition

/**
 * Must realtime ask "Was that a yes?" before it takes these spoken words? The person may be talking to someone else ("yes, I
 * think we should go to the cinema tonight", "I'll send her one"), or asking for a change first ("yes, change it to Friday"):
 * the first must not send anything, the second must not send it unchanged. So on a card whose yes is hard to take back, a yes
 * (a word of agreement, or the option that does it) counts at once only when it says nothing the card did not.
 */
export function maybeYes(text: string, card: CardInfo): boolean {
  const choices = card.choices ?? [];
  if (!HARD_TO_UNDO.test(norm([card.message, ...choices].join(' '))) || (!choices.length && !asksForYes(card.message)) || isYesNo(text)) return false;
  const t = norm(text), a = matchCard(text, card);
  if (a ? !goesAhead(a, card) || ordinal(t, choices.length) >= 0 : !AGREES.test(t)) return false;
  const onCard = sig([card.message, ...choices].join(' '));
  return sig(t).some(w => !YES_TALK.has(w) && !onCard.some(c => like(w, c)));
}

/** A yes to that question and nothing else: "yes", "sure", or the option that does it by name or number. */
export function plainYes(text: string, card: CardInfo, typed = false): boolean {
  if (maybeYes(text, card)) return false;
  const word = matchCard(text, { id: card.id, message: '' }, false, typed);   // yes or no, whatever the card's options are
  if (word) return 'resume' in word;
  const a = matchCard(text, card);
  if (a) return goesAhead(a, card);
  return isYesNo(text) && !/\b(?:no|nope)\b/.test(norm(text));
}

/** Wording for the line printed when a card is answered. */
export function describeAnswer(a: CardAnswer, card: CardInfo): string {
  if ('choice' in a) return card.choices?.[a.choice] ?? `option ${a.choice + 1}`;
  if ('reply' in a) return a.reply;
  return 'resume' in a ? 'yes' : 'no';
}

/** A request that starts media playing: after it, realtime goes dormant so what plays is not mistaken for speech. */
export function startsMedia(text: string): boolean {
  const t = norm(afterReaction(text)).replace(FILLER, '');
  return /^(?:play|put on|queue up|start playing|listen to|resume playing|resume the (?:music|song|video))\b/.test(t) && !/^play (?:pause|\/)/.test(t);
}
