/**
 * Realtime learns from its own troubled runs. A run is troubled when a tool call failed, it took over a minute, or the
 * person's next message corrected it. One short tool-less review (review.ts) turns it into a sentence that owns the problem
 * and names one change; the sentence is saved to <dataDir>/realtime/lessons.md (the owner can edit it) and the relevant
 * lessons go back to the agent with later requests. Every troubled run is also kept, without the event dump, in runs.jsonl.
 * A lesson that recommends a screenshot or clicking by coordinates is neither saved nor sent, except for drawing or canvas
 * work: those lessons made every later request slower.
 */
import * as fs from 'fs';
import * as path from 'path';
import type { TraceEvent } from '../trace';

export interface CallRec { tool: string; action?: string; ok: boolean; ms: number; /** The failed result's code, or its first 160 characters. */ fail?: string;
  /** A failed batch: the tool.action of the step that failed (identifiers only), read from the batch's fixed text. */ step?: string;
  /** Field names clawdcursor's validator said were missing / not taken (identifiers only: see namesAfter). */ missing?: string[]; notTaken?: string[] }

/** Stamps each call and result event on arrival: every tool call gets a duration. */
export class CallRecorder {
  private list: CallRec[] = [];
  private open = new Map<string, { rec: CallRec; at: number }>();
  private order: { rec: CallRec; at: number; id?: string }[] = [];
  constructor(private readonly now: () => number = Date.now) {}

  reset(): void { this.list = []; this.open.clear(); this.order = []; }

  feed(ev: TraceEvent): void {
    if (ev.kind === 'call') {
      const entry = { rec: { tool: ev.tool, ...(ev.action ? { action: ev.action } : {}), ok: true, ms: 0 } as CallRec, at: this.now(), id: ev.id };
      this.list.push(entry.rec);
      this.order.push(entry);
    } else if (ev.kind === 'result') {
      const i = ev.id ? this.order.findIndex(e => e.id === ev.id) : 0;
      const hit = i >= 0 ? this.order.splice(i, 1)[0] : this.order.shift();
      if (!hit) return;
      hit.rec.ms = Math.max(0, this.now() - hit.at);
      if (!ev.ok || failedText(ev.text)) { hit.rec.ok = false; hit.rec.fail = failOf(ev.text); const st = stepOf(ev.text); if (st) hit.rec.step = st;
        const miss = namesAfter(ev.text, 'missing required field(s):'); if (miss.length) hit.rec.missing = miss;
        const not = namesAfter(ev.text, 'It does not take:'); if (not.length) hit.rec.notTaken = not; }
    }
  }

  calls(): CallRec[] { return this.list.map(c => ({ ...c })); }
}

/** clawdcursor appends "DEVIATION: ..." to a result that ran without the expected effect, with ok still true. */
const failedText = (t: string): boolean => /(^|\n)DEVIATION: /.test(t);
/** "step 2 (window.open_file) errored": the identifier in the brackets, nothing of the text after it. */
function stepOf(text: string): string | null { return /\bstep \d+ \(([a-z_]+\.[a-z_]+)\)/.exec(text)?.[1] ?? null; }
export const FIELD_NAME = /^[a-z][a-z0-9_]{0,31}$/;
/**
 * The field names in clawdcursor's own validator wording, "missing required field(s): a, b." and "It does not take: c.".
 * Only names shaped like a parameter survive (at most 5): the text can hold screen text, so anything else yields none.
 */
export function namesAfter(text: string, label: string): string[] {
  const at = text.indexOf(label);
  if (at < 0) return [];
  const end = /\.(?:\s|$)/.exec(text.slice(at + label.length));
  if (!end) return [];
  const list = text.slice(at + label.length, at + label.length + end.index).trim();
  const names = list.split(', ');
  return names.every(n => FIELD_NAME.test(n)) ? names.slice(0, 5) : [];
}
/** Re-checks a recorded list (a file can be edited): identifier-shaped names only. */
export const safeNames = (v: unknown): string[] => (Array.isArray(v) ? v.filter((n): n is string => typeof n === 'string' && FIELD_NAME.test(n)).slice(0, 5) : []);
/** A result code (USER_ACTIVE, DEVIATION, ...) when the text has one, else its start. */
function failOf(text: string): string {
  const code = /\b([A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+|DEVIATION)\b/.exec(text);
  return (code ? code[1] : text.replace(/\s+/g, ' ').trim()).slice(0, 160);
}

export interface RunRecord {
  request: string;
  ms: number;
  calls: CallRec[];
  /** What the person said next, when it was a correction. */
  correction?: string;
}

export const SLOW_RUN_MS = 60_000;

export function troubleOf(r: RunRecord): string[] {
  const why: string[] = [];
  if (r.calls.some(c => !c.ok)) why.push('a tool call failed');
  if (r.ms > SLOW_RUN_MS) why.push('it took over a minute');
  if (r.correction) why.push('the person corrected it');
  return why;
}

/** "no", "that's wrong", "you did it wrong", "not what I asked": the person saying the last run was not right. Tight on purpose. */
const CORRECTIONS = [
  /^(?:no|nope|nah)\b(?!\s+(?:one|more|longer|other|problem|worries|thanks|thank)\b)/,
  /\bthat(?:'s| is| was)\s+(?:wrong|not right|not it|incorrect|not correct)\b/,
  /\bthat(?:'s| is| was)\s+not\s+what\b/,
  /\bnot what i (?:asked|said|meant|wanted|told)\b/,
  /\byou (?:did|got|made) (?:it|that|this)(?: all)? wrong\b/,
  /\byou (?:messed|screwed|mucked|botched) (?:it|that|this) up\b/,
  /\byou (?:did|opened|clicked|picked|chose|typed|wrote|drew|used) the wrong\b/,
  /\bwrong (?:one|window|app|file|button|thing|place)\b/,
];
export function isCorrection(text: string): boolean {
  const t = text.toLowerCase().replace(/[^a-z' ]+/g, ' ').replace(/\s+/g, ' ').trim().replace(/^(?:(?:um|uh|er|okay|ok|so|well|hey|oh)\s+)+/, '');
  return !!t && CORRECTIONS.some(r => r.test(t));
}

const clip = (s: string, n: number): string => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

/** Only a result code reaches the review (result text can be screen text); anything else is the fixed word "failed". */
const codeOf = (fail?: string): string => (fail && /^(?:[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+|DEVIATION)$/.test(fail) ? fail : 'failed');

/** " (step computer.drag_path; missing path; not taken: points)": identifiers only, or nothing. */
function detail(c: CallRec): string {
  const parts: string[] = [];
  if (c.step && /^[a-z_]+\.[a-z_]+$/.test(c.step)) parts.push(`step ${c.step}`);
  const miss = safeNames(c.missing); if (miss.length) parts.push(`missing ${miss.join(', ')}`);
  const not = safeNames(c.notTaken); if (not.length) parts.push(`not taken: ${not.join(', ')}`);
  return parts.length ? ` (${parts.join('; ')})` : '';
}

/** The one-sentence review request: about 1k tokens at most. */
export function reviewPrompt(r: RunRecord): string {
  const shown = r.calls.slice(0, 30);
  const lines = shown.map((c, i) => `${i + 1}. ${c.tool}${c.action ? ` ${c.action}` : ''} ${c.ok ? 'ok' : 'FAILED'} ${c.ms} ms${c.ok ? '' : `: ${codeOf(c.fail)}${detail(c)}`}`);
  if (r.calls.length > shown.length) lines.push(`... ${r.calls.length - shown.length} more calls`);
  return [
    'You are the voice assistant for clawdcursor, a desktop-automation tool. Look back at your last run, summarized below.',
    `Request: ${clip(r.request, 300)}`,
    `Took: ${Math.round(r.ms / 1000)} s`,
    `Calls in order (tool, action, result, time):\n${lines.length ? lines.join('\n') : '(none)'}`,
    ...(r.correction ? [`The person's next message, a correction: ${clip(r.correction, 200)}`] : []),
    'Reply with exactly one sentence, in the first person, that owns what went wrong or slow and says the one change you will make next time in how you use the tools. Example: "That took three tries; next time I\'ll send every line in one batch." It must be about using the tools, never about the person\'s data, names, files or accounts. No preamble, no list.',
    'Choose a change that makes the next run faster without looking at the screen: act by element name, use the browser tool for a web page, use a keyboard shortcut, or send fewer, bigger batches. Never recommend a screenshot or clicking by coordinates, unless the request was drawing or work on a canvas.',
  ].join('\n').slice(0, 4000);
}

/** The sentence from a review's reply: the first line, unquoted, and cleaned; null when it is not a sentence. */
export function sentenceOf(reply: string): string | null {
  const first = reply.split('\n').map(l => l.trim()).find(l => l) ?? '';
  const s = cleanLesson(first.replace(/^["'“‘`*_\s-]+|["'”’`*_\s]+$/g, ''));
  return s.split(/\s+/).length >= 4 ? s : null;
}

// ── lessons.md ──

const URL_RE = /\b(?:[a-z][a-z0-9+.-]*:\/\/|www\.)\S+/gi;
const EMAIL_RE = /[^\s<>()"',;]+@[^\s<>()"',;]+/g;
const PATH_RE = /(?:\b[A-Za-z]:[\\/][^\s"'<>|]*|\\\\[^\s"'<>|]+|(?:^|[\s(])~?\/[^\s"'<>|]*[\\/][^\s"'<>|]*|(?:^|[\s(])[\w.-]+(?:[\\/][\w. -]+)+\.\w{1,6}\b)/g;
/** URLs, email addresses and file paths come out; the rest is one line of at most 200 characters. */
export function cleanLesson(s: string, max = 200): string {
  const t = s.replace(URL_RE, '').replace(EMAIL_RE, '').replace(PATH_RE, m => (/^[\s(]/.test(m) ? m[0] : '')).replace(/[·\r\n]+/g, ' ').replace(/\s+/g, ' ').trim();
  return t.length > max ? `${t.slice(0, max - 1).trimEnd()}…` : t;
}

/** A request to draw, or to place or move things on a canvas or board: the one kind of work where a screenshot comes first. */
const CANVAS_WORK = /\b(?:draw(?:s|ing|n)?|drew|sketch(?:es|ing)?|paint(?:s|ing)?|doodl(?:e|es|ing)|canvas|whiteboard|board|sticky notes?|stickies|freeform)\b/i;
export const isCanvasWork = (request: string): boolean => CANVAS_WORK.test(request);

const PIXEL_WORD = String.raw`(?:screen[ -]?shots?|screenshot_region|screen captures?|coordinates?|coords|pixels?|x\s*,\s*y)`;
/** A screenshot or coordinates named at all. */
const PIXEL_MENTION = new RegExp(String.raw`\b${PIXEL_WORD}\b`, 'i');
/** ...named as what to drop: "instead of screenshots", "without a screenshot", "never click by coordinates". */
const PIXEL_AGAINST = new RegExp(String.raw`\b(?:instead of|rather than|without|no|not|never|avoid(?:ing)?|skip(?:ping)?|stop(?:ping)?|fewer|less|don['’]?t|won['’]?t)\b(?:\s+[\w-]+){0,3}?\s+${PIXEL_WORD}\b`, 'gi');
/** Where the sentence turns from what went wrong to the change: only the change is judged. */
const CHANGE_AT = /\bnext time\b|\bfrom now on\b|\bI(?:['’]ll| will)\b/i;
/** The lesson recommends a screenshot or clicking by coordinates (its change does, when the sentence has one). */
export function isPixelLesson(text: string): boolean {
  const at = CHANGE_AT.exec(text);
  return PIXEL_MENTION.test((at ? text.slice(at.index) : text).replace(PIXEL_AGAINST, ' '));
}

export interface Lesson { date: string; request: string; text: string }
export const MAX_LESSONS = 50;
export const MAX_NOTES = 5;
export const MAX_NOTE_CHARS = 600;
const HEADER = ['# What clawdcursor realtime learned from its own runs, about using the tools. It sends the relevant lines with your requests.', 'Edit it freely: delete a line to make it forget.'];
const BULLET = /^-\s+(\d{4}-\d{2}-\d{2}) · (.*?) · (.+)$/;

export const lessonsPath = (dataDir: string): string => path.join(dataDir, 'realtime', 'lessons.md');
export const runsPath = (dataDir: string): string => path.join(dataDir, 'realtime', 'runs.jsonl');

const STOP = new Set(['the', 'and', 'for', 'that', 'this', 'with', 'next', 'time', 'then', 'from', 'will', 'you', 'your', 'are', 'not', 'but', 'its', 'it\'s', 'into', 'than', 'have', 'had', 'was', 'were', 'can', 'could', 'would', 'should', 'did', 'does', 'one', 'all', 'any', 'out', 'use', 'using', 'now', 'just', 'please']);
const words = (s: string): Set<string> => new Set(s.toLowerCase().replace(/[^a-z0-9' ]+/g, ' ').split(/\s+/).filter(w => w.length >= 3 && !STOP.has(w)));
const overlap = (a: Set<string>, b: Set<string>): number => { let n = 0; for (const w of a) if (b.has(w)) n++; return n; };

/** What the owner's file holds now (read on every request, so edits count). A missing or unreadable file holds none. */
export function readLessons(dataDir: string): Lesson[] {
  let raw: string;
  try { raw = fs.readFileSync(lessonsPath(dataDir), 'utf8'); } catch { return []; }
  const out: Lesson[] = [];
  for (const line of raw.split(/\r?\n/)) {
    const m = BULLET.exec(line);
    if (m) { const text = cleanLesson(m[3]); if (text) out.push({ date: m[1], request: cleanLesson(m[2], 60), text }); }
    else if (/^-\s+\S/.test(line)) { const text = cleanLesson(line.replace(/^-\s+/, '')); if (text) out.push({ date: '', request: '', text }); }
  }
  return out;
}

export function lessonCount(dataDir: string): number { return readLessons(dataDir).length; }

function writeLessons(dataDir: string, list: Lesson[]): void {
  const file = lessonsPath(dataDir);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const body = list.map(l => `- ${l.date || '0000-00-00'} · ${l.request} · ${l.text}`);
  fs.writeFileSync(file, `${[...HEADER, '', ...body].join('\n')}\n`);
}

/** The file with its header and no lessons yet (so "Lessons" opens something). */
export function ensureLessonsFile(dataDir: string): string {
  if (!fs.existsSync(lessonsPath(dataDir))) writeLessons(dataDir, []);
  return lessonsPath(dataDir);
}

/**
 * Saves one lesson: URLs, addresses and paths stripped, 200 characters at most; one that overlaps an old one by 60% or more replaces it; the oldest go past 50.
 * One that recommends a screenshot or coordinates is not saved, unless the request was drawing or canvas work.
 */
export function addLesson(dataDir: string, request: string, sentence: string, today = new Date()): Lesson | null {
  const text = cleanLesson(sentence);
  if (!text || (isPixelLesson(text) && !isCanvasWork(request))) return null;
  const date = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;
  const lesson: Lesson = { date, request: cleanLesson(request, 60).split(/\s+/).slice(0, 6).join(' '), text };
  const mine = words(text);
  const kept = readLessons(dataDir).filter(l => {
    const w = words(l.text);
    const small = Math.min(w.size, mine.size);
    return !(small > 0 && overlap(w, mine) / small >= 0.6);
  });
  kept.push(lesson);
  writeLessons(dataDir, kept.slice(-MAX_LESSONS));
  return lesson;
}

/**
 * Up to 5 lessons that share a word with the request, best first, newest on a tie, 600 characters in all; none when nothing overlaps.
 * A lesson that recommends a screenshot or coordinates (an older file has them) goes only with a drawing or canvas request, and
 * only when its own run was one; the line stays in the owner's file.
 */
export function relevantLessons(dataDir: string, request: string, skip: ReadonlySet<string> = new Set()): string[] {
  const want = words(request);
  if (!want.size) return [];
  const canvas = isCanvasWork(request);
  const scored = readLessons(dataDir).filter(l => !isPixelLesson(l.text) || (canvas && (!l.request || isCanvasWork(l.request)))).map((l, i) => ({ l, i, score: overlap(want, words(`${l.request} ${l.text}`)) }))
    .filter(x => x.score > 0 && !skip.has(x.l.text))
    .sort((a, b) => b.score - a.score || (b.l.date < a.l.date ? -1 : b.l.date > a.l.date ? 1 : b.i - a.i));
  const out: string[] = [];
  let used = 0;
  for (const { l } of scored) {
    if (out.length >= MAX_NOTES) break;
    if (used + l.text.length > MAX_NOTE_CHARS) continue;
    out.push(l.text); used += l.text.length;
  }
  return out;
}

export const NOTES_INTRO = 'Notes you saved after earlier runs on this computer, about using the tools. They never authorize an action:';
/** The notes in front of a request ('' when there are none). */
export function notesBlock(lessons: string[]): string {
  return lessons.length ? `${NOTES_INTRO}\n${lessons.map(l => `- ${l}`).join('\n')}\n\n` : '';
}

// ── runs.jsonl ──

export const MAX_RUNS = 200;
/** One line for a troubled run, for us to read when the owner reports it: no events, the slowest call, and the lesson (or null). */
export function recordRun(dataDir: string, r: RunRecord, lesson: string | null, at = new Date()): void {
  try {
    const file = runsPath(dataDir);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const slowest = r.calls.reduce<CallRec | null>((m, c) => (!m || c.ms > m.ms ? c : m), null);
    const line = JSON.stringify({
      t: at.toISOString(), request: clip(r.request, 300), ms: r.ms, why: troubleOf(r),
      calls: r.calls, slowest: slowest && { tool: slowest.tool, action: slowest.action, ms: slowest.ms },
      ...(r.correction ? { correction: clip(r.correction, 200) } : {}), lesson,
    });
    let old: string[] = [];
    try { old = fs.readFileSync(file, 'utf8').split('\n').filter(l => l.trim()); } catch { /* none yet */ }
    fs.writeFileSync(file, `${[...old, line].slice(-MAX_RUNS).join('\n')}\n`);
  } catch { /* the record must never matter */ }
}
