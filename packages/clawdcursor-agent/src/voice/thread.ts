/**
 * The thread under the pill (layout A): the last three lines, the older ones dimmed. A done line fades after 8 s and an
 * instant command's answer after 3 s. The pill only draws what it is given; the timing is here, and `onChange` sends the
 * list again each time it changes.
 */
import type { PillLine } from './link';

export type LineKind = 'you' | 'ack' | 'step' | 'done' | 'instant';
export const SHOWN = 3;
export const DONE_FADE_MS = 8000;
export const INSTANT_FADE_MS = 3000;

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
    const fade = kind === 'done' ? DONE_FADE_MS : kind === 'instant' ? INSTANT_FADE_MS : 0;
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
