/**
 * A by-name ACT lands only on an element whose name is the one asked for.
 *
 * `invoke "Blue"` once pressed the swatch "Blue-gray" and reported success (traced run, 2026-12-18): the lookup took the
 * best match, and a name that only starts with the one asked for was good enough. An act on something the caller did not
 * name is never a success, so every place that resolves a name to act on takes an equal name only: the bridges
 * (ps-bridge.ps1, ax-helper.swift, invoke-element.jxa, atspi-bridge.py), the browser driver's click by text and type by
 * label, smart_click and smart_type (accessibility, OCR, the page). Equal means: case, spacing, a Windows access-key "&",
 * a label's trailing colon, a trailing ellipsis ("Save As…", "Save As...") and a shortcut suffix aside. Any other match, a prefix included, is not acted on: it comes back
 * as the structured miss (core/miss-text.ts: reason "ambiguous" with `inexact` and the candidates), result code AMBIGUOUS,
 * and the caller sends the full name. A single call and a step of a batch are the same.
 *
 * Reads (find, state, get_value, read_tree, wait_for, an `expect` guard) stay fuzzy: they act on nothing and their result
 * names what they read. Window titles stay fuzzy too: a title is composite ("Untitled - Paint"), every given field must
 * match, and a close or minimize that matches several windows is refused (platform/window-match.ts).
 */

/** A name as it is compared: as the Windows bridge compares names (ps-bridge.ps1, pass 1). */
const norm = (s: unknown): string => String(s ?? '').replace(/\t.*$/, '').replace(/&/g, '').replace(/\s+/g, ' ').trim().replace(/(?<=[^\s:.…])(?:\s*(?::|…|\.\.\.))+$/, '').toLowerCase();

/** Is `a` the name `b`? Never for an empty name. */
export const sameName = (a: unknown, b: unknown): boolean => norm(a) !== '' && norm(a) === norm(b);
