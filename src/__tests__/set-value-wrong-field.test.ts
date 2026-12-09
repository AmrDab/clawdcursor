/**
 * set_value must put the value into the field that was NAMED, and must never answer "read back ✓" while the value went
 * somewhere else.
 *
 * Live (macOS, Safari 26, clawdcursor 2.4.0, scripted JSON-RPC, a local sign-up form with "Full name" and "Email"):
 * with the keyboard focus in "Email", an AXValue set on "Full name" changed "Email", not "Full name" — WebKit applies a
 * value set to the FOCUSED field. set_value "Full name" then retyped into "Full name" and said "read back ✓"; the next
 * set_value "Email" wrote into "Full name" (focused by then), and the form ended "Full name" = the email address,
 * "Email" = "Casey Test" + the email address. The helper now moves the focus to the named field before the set (the
 * source check below; ax-helper has no entry point that runs without a live AX tree); set_value also reads the field
 * that had the focus, and a set that changed THAT field instead of the named one is a failure that says so.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';
import { buildUnifiedTools } from '../tools/projected/tools';

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });
async function settled<T>(p: Promise<T>): Promise<T> {
  p.catch(() => {});
  await vi.runAllTimersAsync();
  return p;
}

const setTool = buildUnifiedTools().find(t => t.name === 'set_field_value')!;
const BOUNDS: Record<string, { x: number; y: number; width: number; height: number }> = {
  'Full name': { x: 76, y: 199, width: 157, height: 22 },
  Email: { x: 50, y: 236, width: 157, height: 22 },
};

/** A web form the way Safari answers accessibility: a set-value lands in whichever field has the keyboard focus. */
function safariForm(focus: string | null) {
  const fields: Record<string, string> = { 'Full name': '', Email: '' };
  const state = { focus, selectAll: false };
  const el = (name: string) => ({ name, controlType: 'Edit', bounds: BOUNDS[name], processId: 7 });
  const p = {
    platform: 'darwin',
    invokeElement: vi.fn(async (q: any) => {
      if (q.action === 'get-value') return { success: true, data: { value: fields[q.name], method: 'AXValue', readable: true } };
      if (q.action === 'set-value') {
        if (state.focus) fields[state.focus] = q.value;   // WebKit: the FOCUSED field, not q.name
        return { success: true, data: { value: q.value, method: 'AXValue' } };
      }
      return { success: false, data: { reason: 'not_found' } };
    }),
    findElements: vi.fn(async (q: any) => (BOUNDS[q.name] ? [el(q.name)] : [])),
    getFocusedElement: vi.fn(async (): Promise<any> => (state.focus ? { ...el(state.focus), value: fields[state.focus] } : null)),
    mouseClick: vi.fn(async (x: number, y: number) => {
      for (const [n, b] of Object.entries(BOUNDS)) if (x >= b.x && x <= b.x + b.width && y >= b.y && y <= b.y + b.height) state.focus = n;
    }),
    keyPress: vi.fn(async (k: string) => { if (k === 'mod+a') state.selectAll = true; }),
    typeText: vi.fn(async (t: string) => {
      if (!state.focus) return;
      fields[state.focus] = state.selectAll ? t : fields[state.focus] + t;
      state.selectAll = false;
    }),
    getActiveWindow: vi.fn(async (): Promise<any> => ({ processId: 7, title: 'cc-test sign-up' })),
    focusWindow: vi.fn(async () => true),
    listDisplays: vi.fn(async () => [{ bounds: { x: 0, y: 0, width: 1920, height: 1080 }, dpiRatio: 1 }]),
  };
  return { ctx: { platform: p, screen: { physicalWidth: 1920, physicalHeight: 1080 } } as any, fields, p };
}
const set = (ctx: any, name: string, value: string) => settled(setTool.execute({ name, value, processId: 7 }, ctx));

describe('set_value: a set that changed another field is not a success', () => {
  it('the focused "Email" took the value meant for "Full name": failure that names "Email", never ✓', async () => {
    const { ctx, fields, p } = safariForm('Email');
    const r = await set(ctx, 'Full name', 'Casey Test');
    expect(fields.Email).toBe('Casey Test');   // what the platform did
    expect(r.success).toBe(false);
    expect(r.text).not.toMatch(/✓/);
    expect(r.text).toMatch(/"Email"/);
    expect(r.text).toMatch(/not "Full name"|instead of "Full name"/);
    // it does not then type into "Full name" too, leaving two fields changed by one call
    expect(p.typeText).not.toHaveBeenCalled();
  });

  it('the set landed in the named field (it had the focus): read back ✓ as before', async () => {
    const { ctx, fields } = safariForm('Full name');
    const r = await set(ctx, 'Full name', 'Casey Test');
    expect(fields).toEqual({ 'Full name': 'Casey Test', Email: '' });
    expect(r.success).toBe(true);
    expect(r.text).toMatch(/read back ✓/);
  });

  it('no field had the focus and the set did nothing: the typing retry still runs (unchanged)', async () => {
    const { ctx, fields } = safariForm(null);
    const r = await set(ctx, 'Full name', 'Casey Test');
    expect(fields).toEqual({ 'Full name': 'Casey Test', Email: '' });
    expect(r.success).toBe(true);
    expect(r.text).toMatch(/set via keys after the direct set had no effect/);
  });
});

describe('ax-helper set-value: the focus goes to the named field first (WebKit sets the focused one)', () => {
  const swift = fs.readFileSync(path.join(__dirname, '../../scripts/mac/ax-helper.swift'), 'utf8');
  const swiftSet = swift.slice(swift.indexOf('case "set-value":'), swift.indexOf('case "get-value":'));
  it('focuses the element when it does not hold the keyboard focus, before the AXValue set', () => {
    const focus = swiftSet.indexOf('if !hasKeyboardFocus(el, pid: pid)');
    const setAt = swiftSet.indexOf('AXUIElementSetAttributeValue(el, "AXValue" as CFString');
    expect(focus).toBeGreaterThan(-1);
    expect(swiftSet).toMatch(/AXUIElementSetAttributeValue\(el, "AXFocused" as CFString, kCFBooleanTrue\)/);
    expect(setAt).toBeGreaterThan(focus);
  });
  it('another text field keeps the focus: the set is refused, not sent to that field', () => {
    expect(swiftSet).toMatch(/otherFieldFocused/);
    expect(swiftSet).toMatch(/return miss\(action, "[^"]*focus[^"]*", element: el, reason: "focus"\)/);
  });
});
