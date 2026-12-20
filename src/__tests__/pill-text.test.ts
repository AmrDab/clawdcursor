/**
 * The pill's thread never loses a word: the rule the pills break and roll a line by (core/pill-text.ts), checked on every
 * shape of line. The shipped C# and Swift are run against the same cases in pill-text.system.test.ts.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';
import { READ_MS_PER_CHAR, ROW_MIN_MS, SLIDE_MS, rollMs, rollPosition, rowsInView, testMeasure, wrapRows } from '../core/pill-text';
import { PILL_CASES } from './helpers/pill-text-cases';

const squash = (s: string) => s.replace(/ /g, '');

describe('a thread line is broken into rows with nothing lost', () => {
  for (const c of PILL_CASES) {
    it(`${c.name}: every character is on a row, in order, and every row fits`, () => {
      const rows = wrapRows(c.t, c.w, c.l, testMeasure);
      expect(rows.length).toBeGreaterThan(0);
      expect(squash(rows.join(' '))).toBe(squash(c.t));                   // nothing dropped, nothing added, nothing reordered
      rows.forEach((row, i) => {
        const room = Math.max(1, c.w - (i === 0 ? c.l : 0));
        // A row holds what fits. Only a single character wider than the whole slot may stick out (there is nothing to break).
        if (Array.from(row.trim()).length > 1) expect(testMeasure(row), `row ${i + 1} "${row}"`).toBeLessThanOrEqual(room);
      });
    });
  }

  it('words are kept whole when they fit a row: a break inside a word happens only for a word wider than the slot', () => {
    for (const c of PILL_CASES) {
      const words = c.t.split(' ').filter(Boolean);
      const rows = wrapRows(c.t, c.w, c.l, testMeasure);
      const onRows = rows.flatMap(r => r.split(' ').filter(Boolean));
      for (const w of words) if (testMeasure(w) <= c.w) expect(onRows, `${c.name}: "${w}"`).toContain(w);
    }
  });

  it('a first word that does not fit beside "You:" goes whole on the second row; the label stands alone on the first', () => {
    const rows = wrapRows(' abcdefghijklmnopqrstuvwxyzabcdefghijklm and more', 290, 28, testMeasure);
    expect(rows).toEqual(['', 'abcdefghijklmnopqrstuvwxyzabcdefghijklm', 'and more']);
  });

  it('an emoji is never cut in half', () => {
    const rows = wrapRows(`${'a'.repeat(45)}\u{1F600}${'b'.repeat(45)}`, 300, 0, testMeasure);
    for (const r of rows) expect(r).not.toMatch(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/);
    expect(rows.join('')).toContain('\u{1F600}');
  });

  it('a line that fits is one row', () => {
    expect(wrapRows('On it.', 300, 0, testMeasure)).toEqual(['On it.']);
    expect(wrapRows(' open paint', 300, 28, testMeasure)).toEqual([' open paint']);
  });
});

describe('the roll shows every row long enough to read it', () => {
  it('each row is in view, alone, for its reading time (60 ms a character, at least 1.2 s), then slides; the roll rests on the last row', () => {
    for (const c of PILL_CASES) {
      const rows = wrapRows(c.t, c.w, c.l, testMeasure);
      const total = rollMs(rows);
      const alone = rows.map(() => 0);
      for (let ms = 0; ms <= total + 500; ms += 10) {
        const seen = rowsInView(rows, rollPosition(rows, ms));
        if (seen.length === 1) alone[seen[0]] += 10;
      }
      rows.slice(0, -1).forEach((row, i) => expect(alone[i], `${c.name}: row ${i + 1}`).toBeGreaterThanOrEqual(Math.max(ROW_MIN_MS, READ_MS_PER_CHAR * row.length) - 20));
      expect(rollPosition(rows, total)).toBe(rows.length - 1);
      expect(rollPosition(rows, total + 60_000)).toBe(rows.length - 1);   // and stays there
      expect(total).toBe(rows.slice(0, -1).reduce((a, r) => a + Math.max(ROW_MIN_MS, READ_MS_PER_CHAR * r.length) + SLIDE_MS, 0));
    }
  });
});

describe('the pills use the rule, and cut no line to "..."', () => {
  const ps = readFileSync(join(__dirname, '..', '..', 'scripts', 'banner.ps1'), 'utf8');
  const swift = readFileSync(join(__dirname, '..', '..', 'scripts', 'mac', 'overlay.swift'), 'utf8');
  it('Windows: ThreadLine wraps with PillText.Wrap and rolls with PillText.RollPos, dimmed or not', () => {
    const cls = ps.slice(ps.indexOf('public class ThreadLine'), ps.indexOf("'@", ps.indexOf('public class ThreadLine')));
    expect(cls).toContain('PillText.Wrap(t, Width, labelW,');
    expect(cls).toContain('PillText.RollPos(rows, sw.ElapsedMilliseconds)');
    expect(cls).not.toMatch(/if \(Dim \|\|/);                               // 2.6.0: a dimmed line was one row and "..."
    expect(cls).toMatch(/set \{ if \(dim != value\) \{ dim = value; Invalidate\(\); \} \}/);   // dimming does not restart the roll
  });
  it('macOS: ThreadLineView wraps with wrapRows and rolls with rollPosition, dimmed or not', () => {
    const cls = swift.slice(swift.indexOf('final class ThreadLineView'), swift.indexOf('final class MenuHeaderView'));
    expect(cls).toContain('wrapRows(t, width: bounds.width, labelW: labelW, measure: { self.width(of: $0) })');
    expect(cls).toContain('rollPosition(rows, ms:');
    expect(cls).not.toMatch(/if dim \|\|/);
    expect(cls).toMatch(/var dim = false \{ didSet \{ if dim != oldValue \{ needsDisplay = true \} \} \}/);
  });
});

describe('a line that rolls is not faded before its last row has been read', () => {
  // The thread's timing is realtime's (packages/clawdcursor-agent thread.ts), which cannot measure the pill's font: its
  // estimate of the roll must cover the real one at any slot width a pill has.
  it('for every line and every width, the fade comes after the real roll, with time left to read the last row', async () => {
    const { rollMs: estimate, DONE_FADE_MS, INSTANT_FADE_MS } = await import('../../packages/clawdcursor-agent/src/voice/thread');
    const lines = [
      ...PILL_CASES.filter(c => c.l === 0).map(c => c.t),
      'It is 3:45 in the afternoon on Saturday the nineteenth of December, and your next meeting starts in fifteen minutes.',
      'word '.repeat(60).trim(),
    ];
    for (const t of lines) for (const width of [252, 280, 304, 340, 420]) {   // 36 to 60 characters of ordinary text
      const rows = wrapRows(t, width, 0, testMeasure);
      const rest = (base: number) => base + estimate(t) - rollMs(rows);
      // In 2.6.0 an instant answer of two rows had its last row on screen for about 0.2 s.
      expect(rest(INSTANT_FADE_MS), `instant, ${width}: "${t.slice(0, 30)}"`).toBeGreaterThanOrEqual(2000);
      expect(rest(DONE_FADE_MS), `done, ${width}: "${t.slice(0, 30)}"`).toBeGreaterThanOrEqual(5000);
    }
  });
});
