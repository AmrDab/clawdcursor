/**
 * A line of the thread under the pill, as text: how a line too long for its one-row slot is broken into rows, and how its
 * roll through them is timed. The pills draw the line themselves, with their own fonts (scripts/banner.ps1 class PillText,
 * scripts/mac/overlay.swift wrapRows and rollPosition); this file is the same rule in TypeScript. The tests hold all three
 * to it with one set of cases: pill-text.test.ts checks the rule (no word is ever lost, every row fits), and
 * pill-text.system.test.ts runs the shipped C# and Swift against it.
 *
 * The rule: greedy word wrap into rows that fit `width`. Row 1 leaves room for the "You:" label (`labelW`) and keeps the
 * space after it. A word wider than a row is broken inside, never dropped and never clipped; a word that fits a row but not
 * beside the label goes whole on row 2. Every line that does not fit rolls through all its rows, whether or not a newer line
 * has dimmed it: nothing is cut to "...".
 */

/** The width of a text, in the units of `width` (pixels in the pills). */
export type Measure = (text: string) => number;

/** A row is held for its reading time (and at least ROW_MIN_MS), then slides up over SLIDE_MS. */
export const READ_MS_PER_CHAR = 60;
export const ROW_MIN_MS = 1200;
export const SLIDE_MS = 250;

export function wrapRows(source: string, width: number, labelW: number, measure: Measure): string[] {
  const rows: string[] = [];
  const lead = source.startsWith(' ') ? ' ' : '';
  const t = source.replace(/^ +/, '');
  const full = Math.max(1, width);
  const first = Math.max(1, width - labelW - (lead ? measure(lead) : 0));
  let line = '';
  for (const word of t.split(' ')) {
    let avail = rows.length === 0 ? first : full;
    const cand = line === '' ? word : `${line} ${word}`;
    if (measure(cand) <= avail) { line = cand; continue; }
    if (line !== '') { rows.push(line); avail = full; }
    else if (rows.length === 0 && labelW > 0 && measure(word) <= full) { rows.push(''); avail = full; }   // the label alone on row 1
    let rest = Array.from(word);   // by character: an emoji is never cut in half
    while (measure(rest.join('')) > avail && rest.length > 1) {
      let n = 1;
      while (n < rest.length - 1 && measure(rest.slice(0, n + 1).join('')) <= avail) n++;
      rows.push(rest.slice(0, n).join(''));
      rest = rest.slice(n);
      avail = full;
    }
    line = rest.join('');
  }
  rows.push(line);
  if (rows[0] !== '') rows[0] = lead + rows[0];
  return rows;
}

/** How long row `i` is held before it slides up. */
export const rowHoldMs = (row: string): number => Math.max(ROW_MIN_MS, READ_MS_PER_CHAR * row.length);

/** From the first row shown to the last row at rest. */
export function rollMs(rows: string[]): number {
  let ms = 0;
  for (let i = 0; i < rows.length - 1; i++) ms += rowHoldMs(rows[i]) + SLIDE_MS;
  return ms;
}

/** Where the roll is `ms` after it began, in rows from the top (2.5 = halfway from row 3 to row 4). It rests on the last row. */
export function rollPosition(rows: string[], ms: number): number {
  let t = ms;
  for (let i = 0; i < rows.length - 1; i++) {
    const hold = rowHoldMs(rows[i]);
    if (t < hold) return i;
    t -= hold;
    if (t < SLIDE_MS) { const u = t / SLIDE_MS; return i + u * u * (3 - 2 * u); }
    t -= SLIDE_MS;
  }
  return Math.max(0, rows.length - 1);
}

/** Which rows are in the one-row slot at a roll position (one at rest, two during a slide): what the person can read then. */
export function rowsInView(rows: string[], pos: number): number[] {
  const out: number[] = [];
  for (let i = 0; i < rows.length; i++) if (Math.abs(i - pos) < 1) out.push(i);
  return out;
}

/**
 * A fixed measure for the tests, the same in the C# and Swift ports: narrow letters 4, wide ones 10, the rest 7, each
 * character once (an emoji is one). Real pills measure with their fonts.
 */
export const testMeasure: Measure = text => {
  let w = 0;
  for (const ch of text) w += 'il .,'.includes(ch) ? 4 : 'WMmw'.includes(ch) ? 10 : 7;
  return w;
};
