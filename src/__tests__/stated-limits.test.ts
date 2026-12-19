/**
 * Every number the agent is told is the number the code enforces. The texts come from the committed schema snapshot (what
 * initialize / tools/list serve: tool descriptions, parameter descriptions, server instructions); the numbers from
 * core/stated-limits.ts, which the code checks against. A text that names another number, or a limit that a piece of
 * advice cannot be followed within, fails here.
 */
import { describe, it, expect } from 'vitest';
import fs from 'fs';
import path from 'path';
import * as L from '../core/stated-limits';
import { DEFAULT_MAX_STEPS } from '../tools/batch';
import { MIN_CHOICES, MAX_CHOICES, MAX_CHOICE_LEN, MAX_PLACEHOLDER_LEN } from '../core/pause-gate';

const snapshot = fs.readFileSync(path.join(__dirname, '..', '..', 'schema.snapshot.json'), 'utf8');
const has = (s: string) => expect(snapshot, s).toContain(s);

describe('stated limits agree with the code', () => {
  it('the batch cap is the shared constant, and its parameter text names it', () => {
    expect(DEFAULT_MAX_STEPS).toBe(L.BATCH_MAX_STEPS);
    has(`refused before step 1 (default ${L.BATCH_MAX_STEPS})`);
  });

  it('the drawing advice names the batch cap, and a board fits in it (18 strokes + tools + a fill)', () => {
    has(`ONE batch (at most ${L.BATCH_MAX_STEPS} steps`);
    expect(L.BATCH_MAX_STEPS).toBeGreaterThanOrEqual(18 + 6 + 4);
  });

  it('click path: points, seconds and interval are the enforced ones', () => {
    has(`At most ${L.CLICK_PATH_MAX_POINTS} points and ${L.CLICK_PATH_MAX_MS / 1000} s (points × interval_ms) per call.`);
    has(`milliseconds between clicks (default ${L.CLICK_INTERVAL_DEFAULT_MS}, max ${L.CLICK_INTERVAL_MAX_MS})`);
    // the default interval fills the point cap within the time cap, or the advice "a pen path in one call" breaks
    expect(L.CLICK_PATH_MAX_POINTS * L.CLICK_INTERVAL_DEFAULT_MS).toBeLessThanOrEqual(L.CLICK_PATH_MAX_MS);
  });

  it('pause_for_user: wait bound and card limits', () => {
    has(`default ${L.PAUSE_WAIT_DEFAULT_S}, clamped ${L.PAUSE_WAIT_MIN_S}–${L.PAUSE_WAIT_MAX_S}`);
    has(`(default ${L.PAUSE_WAIT_DEFAULT_S}).`);
    has(`${MIN_CHOICES}-${MAX_CHOICES} distinct one-line strings, each at most ${MAX_CHOICE_LEN} characters`);
    has(`placeholder (a hint, at most ${MAX_PLACEHOLDER_LEN} characters)`);
  });

  it('wait range', () => {
    has(`Duration to wait (${L.WAIT_MIN_S} to ${L.WAIT_MAX_S})`);
  });

  it('screenshot max_edge advice (512) is inside the range the tool accepts', () => {
    const m = /\(64–(\d+), default \d+\)/.exec(snapshot);
    expect(m).not.toBeNull();
    expect(512).toBeLessThanOrEqual(Number(m![1]));
    expect(512).toBeGreaterThanOrEqual(64);
  });
});
