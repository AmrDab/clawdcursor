/**
 * Inside a batch, a by-name ACT lands only on an element named exactly as asked.
 *
 * Name lookup is fuzzy on purpose (exact, then "starts with", then "contains"), and a single call says what it matched, so
 * the caller can look before its next call. A batch has no such look: `invoke "Blue"` pressed the swatch "Blue-gray" and
 * the steps after it filled a shape with the wrong colour (traced run, 2026-12-18). So batch.ts runs every step inside
 * `withExactNames`, and each place that resolves a name to act on reads `exactNamesOnly()`: the platform adapters pass
 * `exact` to their bridge (ps-bridge.ps1, ax-helper.swift, atspi-bridge.py), the CDP driver takes its first tier only,
 * smart_click takes a whole OCR phrase only. A name that differs only in case or spacing is exact. A partial match is
 * not acted on: it is noted here, structured, and the batch halts before the step with the closest names.
 *
 * Reads (find, state, get_value, read_tree) stay fuzzy: they act on nothing and their result names what they read.
 */
import { AsyncLocalStorage } from 'async_hooks';

/** The name a step asked for, and the closest names on screen (screen text: quote it). */
export interface InexactMiss { asked: string; closest: string[] }

const scope = new AsyncLocalStorage<{ miss?: InexactMiss }>();
const MAX_CLOSEST = 3;

/** Run one batch step: by-name acts inside it are exact-only. `miss`: the first partial match that was refused. */
export async function withExactNames<T>(fn: () => Promise<T>): Promise<{ result: T; miss?: InexactMiss }> {
  const s: { miss?: InexactMiss } = {};
  const result = await scope.run(s, fn);
  return { result, ...(s.miss ? { miss: s.miss } : {}) };
}

/** Is this call a step of a batch, where a name must match exactly to be acted on? */
export const exactNamesOnly = (): boolean => scope.getStore() !== undefined;

/** The same, for one bridge action: a value read acts on nothing, and scroll-to-visible is aimed by where the element was. */
export const exactFor = (action?: string): boolean => exactNamesOnly() && action !== 'get-value' && action !== 'scroll-to-visible';

/** Case and spacing aside (and Windows' access-key "&" and a label's trailing colon, as its bridge compares names). */
const norm = (s: unknown): string => String(s ?? '').replace(/&/g, '').replace(/\s+/g, ' ').trim().replace(/:$/, '').trim().toLowerCase();
export const sameName = (a: unknown, b: unknown): boolean => norm(a) !== '' && norm(a) === norm(b);

/** A partial match was refused: remember the first one of the step, for the batch's halt line. */
export function noteInexact(asked: string, closest: readonly unknown[]): void {
  const s = scope.getStore();
  if (!s || s.miss) return;
  const names = [...new Set(closest.map(c => String(c ?? '').replace(/\s+/g, ' ').trim().slice(0, 80)).filter(Boolean))];
  s.miss = { asked, closest: names.slice(0, MAX_CLOSEST) };
}

/** The same, from a bridge's structured miss (core/miss-text.ts): reason "ambiguous" with `inexact` and its candidates. */
export function noteInexactMiss(asked: string | undefined, data: Record<string, unknown> | undefined): void {
  if (!asked || data?.reason !== 'ambiguous' || data.inexact !== true) return;
  const list = Array.isArray(data.candidates) ? data.candidates as Array<{ name?: unknown }> : [];
  noteInexact(asked, list.map(c => c?.name));
}
