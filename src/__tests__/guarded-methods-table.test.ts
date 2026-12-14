/**
 * Which methods of an input layer are guarded and how (window-checked input, or stop-only), and what the pill says for
 * each: one table (pointer-guard.ts GUARDED_METHODS) feeds both, so a method can not be guarded without words on the
 * pill, or named on the pill without being guarded.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { guardInputMethods, setInputGuard, GUARDED_METHODS, isForegroundInput, setOnAgentWait } from '../platform/pointer-guard';
import { activityLabel } from '../core/banner';

const METHODS = [
  'mouseClick', 'mouseDoubleClick', 'mouseRightClick', 'mouseDown', 'mouseUp', 'mouseDrag', 'mouseScroll', 'mouseMove',
  'mouseMoveRelative', 'typeText', 'keyPress', 'keyDown', 'keyUp',
  'invokeElement', 'scrollIntoView', 'setWindowState', 'setWindowBounds', 'navigate', 'click', 'clickByText', 'typeInField',
  'typeByLabel', 'focus', 'selectOption', 'pressKey', 'refAct', 'writeClipboard', 'evaluate', 'switchTab', 'launchApp', 'focusWindow',
  'readClipboard', 'getUiTree', 'snapshot', 'readRef', 'refName',
];

afterEach(() => setInputGuard(null));

describe('guarded methods', () => {
  it('how each method is guarded, and what the pill says for it', async () => {
    const calls: string[] = [];
    setInputGuard({
      stopCheck: () => { calls.push('stop'); }, before: async () => { calls.push('window'); }, done: () => {},
      focused: async () => {}, launched: async () => {}, byName: async () => { calls.push('byName'); },
    });
    const layer = guardInputMethods(Object.fromEntries(METHODS.map(m => [m, vi.fn(async () => true)])));
    const rows: string[] = [];
    for (const m of METHODS) {
      calls.length = 0;
      await (layer as Record<string, (...a: unknown[]) => Promise<unknown>>)[m]('x', 1);
      rows.push(`${m.padEnd(18)}${[...new Set(calls)].join('+') || '-'} | ${activityLabel(m, 'msedge') ?? '-'}`);
    }
    expect(`\n${rows.join('\n')}\n`).toMatchInlineSnapshot(`
      "
      mouseClick        stop+window | Clicking in Edge
      mouseDoubleClick  stop+window | Clicking in Edge
      mouseRightClick   stop+window | Clicking in Edge
      mouseDown         stop+window | Clicking in Edge
      mouseUp           - | -
      mouseDrag         stop+window | Dragging in Edge
      mouseScroll       stop+window | Scrolling in Edge
      mouseMove         stop | -
      mouseMoveRelative stop | -
      typeText          stop+window | Typing in Edge
      keyPress          stop+window | Pressing keys in Edge
      keyDown           stop+window | Pressing keys in Edge
      keyUp             - | -
      invokeElement     stop+byName | Clicking
      scrollIntoView    stop | Scrolling
      setWindowState    stop | Arranging windows
      setWindowBounds   stop | Arranging windows
      navigate          stop | Opening a page
      click             stop | Clicking
      clickByText       stop | Clicking
      typeInField       stop | Typing
      typeByLabel       stop | Typing
      focus             stop | Clicking
      selectOption      stop | Choosing an option
      pressKey          stop | Pressing keys
      refAct            stop | Using the page
      writeClipboard    stop | -
      evaluate          stop | -
      switchTab         stop | -
      launchApp         stop | Opening an app
      focusWindow       stop | -
      readClipboard     - | -
      getUiTree         - | -
      snapshot          - | -
      readRef           - | -
      refName           - | -
      "
    `);
  });
});

describe('the two modes of the table', () => {
  it('real keyboard and mouse input is foreground; by element, by window handle and page acts are background', () => {
    const kind = (m: string) => GUARDED_METHODS[m].kind;
    for (const m of ['mouseClick', 'mouseDrag', 'mouseScroll', 'typeText', 'keyPress', 'keyDown']) expect(kind(m)).toBe('foreground');
    for (const m of ['invokeElement', 'deliverToWindow', 'navigate', 'typeInField', 'evaluate', 'writeClipboard']) expect(kind(m)).toBe('background');
    expect(kind('launchApp')).toBe('launch');
    expect(Object.values(GUARDED_METHODS).map(g => g.kind).sort().filter((k, i, a) => a.indexOf(k) === i)).toEqual(['background', 'foreground', 'launch']);
  });

  it('the indicator shows foreground for real input and for a pointer move (it moves the real cursor), not for a background act', () => {
    for (const m of ['mouseClick', 'keyPress', 'mouseMove', 'mouseMoveRelative']) expect(isForegroundInput(m)).toBe(true);
    for (const m of ['invokeElement', 'deliverToWindow', 'navigate', 'click', 'writeClipboard', 'launchApp']) expect(isForegroundInput(m)).toBe(false);
  });
});

describe('a launch tells the pill it waits for the app', () => {
  it('"waiting for <app> to load" while the launch runs, and cleared after, a failed one too', async () => {
    const seen: Array<string | null> = [];
    setOnAgentWait(w => seen.push(w));
    setInputGuard({ stopCheck: () => {}, before: async () => {}, done: () => {}, focused: async () => {}, launched: async () => {}, byName: async () => {} });
    let during: Array<string | null> = [];
    const layer = guardInputMethods({
      async launchApp(_n: string) { during = [...seen]; return { pid: 1 }; },
    });
    await layer.launchApp('Notepad');
    expect(during).toEqual(['waiting for Notepad to load']);
    expect(seen).toEqual(['waiting for Notepad to load', null]);
    seen.length = 0;
    const failing = guardInputMethods({ async launchApp(_n: string): Promise<{ pid: number }> { throw new Error('no such app'); } });
    await expect(failing.launchApp('Nope')).rejects.toThrow('no such app');
    expect(seen).toEqual(['waiting for Nope to load', null]);
    setOnAgentWait(null);
  });
});
