/**
 * The thread under the pill (layout A): the last three lines, the older ones dimmed. A done line fades 8 s after it has been
 * shown in full, and an instant command's answer 3 s after. The pill only draws what it is given; the timing is here, and
 * `onChange` sends the list again each time it changes. A line too long for the pill rolls up row by row like a teleprompter
 * (core/pill-text.ts), so its fade starts only once that roll is over: the last row is read as long as a short line is.
 */
import type { PillLine } from './link';

export type LineKind = 'you' | 'ack' | 'step' | 'done' | 'instant';
export const SHOWN = 3;
export const DONE_FADE_MS = 8000;
export const INSTANT_FADE_MS = 3000;
/** The fewest characters a row of the pill's thread holds (wide letters; ordinary text runs to about 48): a longer line may roll. */
export const ROW_CHARS = 36;
/** The pill's roll (core/pill-text.ts): a row is held 60 ms a character, about 200 words a minute, and at least 1.2 s; then it slides up over 250 ms. */
export const READ_MS_PER_CHAR = 60;
export const ROW_MIN_MS = 1200;
export const SLIDE_MS = 250;

/**
 * How long the pill may take to roll this line to its last row, at most; 0 when it fits one row for sure. The pill breaks the
 * line with its own font, so the count of rows is taken at the narrowest (ROW_CHARS), and every character is given its
 * reading time: never less than the real roll, so no row is cut short by the fade.
 */
export function rollMs(line: string): number {
  if (line.length <= ROW_CHARS) return 0;
  const rows = Math.ceil(line.length / ROW_CHARS);
  return Math.max(line.length * READ_MS_PER_CHAR, (rows - 1) * ROW_MIN_MS) + (rows - 1) * SLIDE_MS;
}

interface Entry { kind: LineKind; text: string; timer: ReturnType<typeof setTimeout> | null }

export class Thread {
  private entries: Entry[] = [];
  constructor(private readonly onChange: (lines: PillLine[]) => void) {}

  /** A step replaces the step before it (one live step at a time); a done or instant line ends the request's steps. */
  add(kind: LineKind, text: string): void {
    const line = text.replace(/\s+/g, ' ').trim();
    if (!line) return;
    if (kind === 'step') this.entries = this.drop(e => e.kind === 'step');
    if (kind === 'done' || kind === 'instant') this.entries = this.drop(e => e.kind === 'step' || e.kind === 'ack');
    if (kind === 'you') this.entries = this.drop(e => e.kind === 'done' || e.kind === 'instant' || e.kind === 'ack');
    const entry: Entry = { kind, text: line, timer: null };
    const base = kind === 'done' ? DONE_FADE_MS : kind === 'instant' ? INSTANT_FADE_MS : 0;
    const fade = base ? base + rollMs(line) : 0;
    if (fade) {
      entry.timer = setTimeout(() => { this.entries = this.entries.filter(e => e !== entry); this.send(); }, fade);
      entry.timer.unref?.();
    }
    this.entries.push(entry);
    this.send();
  }

  clear(): void {
    this.entries = this.drop(() => true);
    this.send();
  }

  /** The last three lines; every one but the newest is dimmed. */
  view(): PillLine[] {
    const last = this.entries.slice(-SHOWN);
    return last.map((e, i) => ({ t: e.text, d: i < last.length - 1 }));
  }

  private drop(pred: (e: Entry) => boolean): Entry[] {
    return this.entries.filter(e => { if (pred(e)) { if (e.timer) clearTimeout(e.timer); return false; } return true; });
  }
  private send(): void { this.onChange(this.view()); }
}
