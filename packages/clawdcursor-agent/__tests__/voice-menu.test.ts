/** The pill's right-click menu: what it shows for each state, and what each row does. */
import { describe, it, expect, vi } from 'vitest';
import { buildMenu, type Item, type Menu, type MenuState } from '../src/voice/menu';
import { SAMPLE_RATE, type Hook, type Mic, type MicDevice } from '../src/voice/engine';
import { HOTKEY_CAPTURE_MS, SIGN_IN_MS, VoiceSession, type MenuDeps } from '../src/voice/session';
import type { VoiceAgent } from '../src/voice/agent';
import type { CardInfo, Link, PillLine, PillState } from '../src/voice/link';
import type { RealtimeConfig } from '../src/voice/config';

const base: MenuState = {
  mode: 'idle', working: null, card: false, held: false, micLost: false, keyCapture: false,
  agent: 'claude', model: 'opus', avail: { claude: 'ok', codex: 'ok' },
  wakeOn: true, wakeCan: true, wakeTooSlow: false, hotkey: 'Ctrl+Win',
  speech: [
    { id: 'parakeet-0.6b', label: 'Parakeet 0.6B v3', hint: '25 languages, most accurate', installed: true, size: 488_251_891 },
    { id: 'parakeet-110m', label: 'Parakeet 110M', hint: 'English only, smaller, faster', installed: false, size: 108_035_095 },
  ], speechCurrent: 'parakeet-0.6b', speechBusy: null,
  mics: [{ index: 0, name: 'Headset', isDefault: true }, { index: 1, name: 'Webcam', isDefault: false }],
};
const rows = (items: Item[]) => items.filter((i): i is Exclude<Item, { line: true }> => 'id' in i);
const find = (m: Menu, id: string) => rows(m.items).find(i => i.id === id)!;

describe('the header says what realtime is doing', () => {
  const head = (over: Partial<MenuState>) => { const m = buildMenu({ ...base, ...over }); return [m.state, m.kind]; };
  it.each([
    ['ready', {}, ['Ready', 'ok']],
    ['listening', { mode: 'listening' }, ['Listening', 'ok']],
    ['dormant with the wake word', { mode: 'dormant' }, ["Dormant · say 'hey realtime'", 'ok']],
    ['dormant without it', { mode: 'dormant', wakeOn: false }, ['Dormant · tap Ctrl+Win', 'ok']],
    ['working', { working: 'Typing in Edge' }, ['Working: Typing in Edge', 'busy']],
    ['working, no step yet', { working: '' }, ['Working', 'busy']],
    ['a card is open', { card: true, working: 'x' }, ['Waiting for you', 'busy']],
    ['paused', { held: true }, ['Paused', 'busy']],
    ['pressing the new hotkey', { keyCapture: true }, ['Press the new hotkey (Esc cancels)', 'busy']],
    ['downloading a speech model', { speechBusy: 'Downloading speech model 45%' }, ['Downloading speech model 45%', 'busy']],
    ['working outranks the download', { speechBusy: 'Downloading speech model 45%', working: 'Typing' }, ['Working: Typing', 'busy']],
    ['the microphone is lost', { micLost: true, card: true }, ['Microphone lost', 'warn']],
  ] as [string, Partial<MenuState>, string[]][])('%s', (_n, over, want) => { expect(head(over)).toEqual(want); });
  it('a long step is cut to the pill\'s width', () => { expect(buildMenu({ ...base, working: 'x'.repeat(100) }).state).toHaveLength(60); });
});

describe('the menu', () => {
  it('has Model, the voice rows, Pause, Stop and Quit, in that order', () => {
    const m = buildMenu(base);
    expect(m.title).toBe('clawdcursor realtime');
    expect(rows(m.items).map(r => r.id)).toEqual(['model', 'speech', 'wake:toggle', 'mic', 'hotkey:change', 'pause', 'stop', 'quit']);
    expect(m.items.filter(i => 'line' in i)).toHaveLength(3);
  });
  it('offers Resume instead of Pause while paused', () => {
    expect(rows(buildMenu({ ...base, held: true }).items).map(r => r.id)).toContain('resume');
    expect(rows(buildMenu({ ...base, held: true }).items).map(r => r.id)).not.toContain('pause');
  });
  it('a lost microphone puts a fix row first', () => {
    const first = buildMenu({ ...base, micLost: true }).items[0];
    expect(first).toMatchObject({ id: 'fix:mic', fix: true });
  });
  it('every id is one the pill accepts, and every label and hint fits', () => {
    const all = (items: Item[]): Item[] => items.flatMap(i => ('children' in i && i.children ? [i, ...all(i.children)] : [i]));
    for (const st of [base, { ...base, avail: { claude: 'missing', codex: 'signin' } }, { ...base, mics: [] }] as MenuState[]) {
      for (const i of rows(all(buildMenu(st).items))) {
        expect(i.id).toMatch(/^[a-z0-9:._-]{1,80}$/);
        expect(i.label.length).toBeLessThanOrEqual(60);
        expect((i.hint ?? '').length).toBeLessThanOrEqual(30);
      }
    }
  });
});

describe('the Model row', () => {
  const kids = (st: MenuState) => rows((find(buildMenu(st), 'model').children)!);
  it('shows the current model as its hint', () => {
    expect(find(buildMenu(base), 'model').hint).toBe('Opus 5.5');
    expect(find(buildMenu({ ...base, model: undefined }), 'model').hint).toBe("Claude Code's default");
    expect(find(buildMenu({ ...base, agent: 'codex', model: undefined }), 'model').hint).toBe('Codex default');
  });
  it('lists Claude\'s models most capable first, then its default, then Codex, with the current one checked', () => {
    const k = kids(base);
    expect(k.map(r => r.id)).toEqual(['model:claude:opus', 'model:claude:sonnet', 'model:claude:haiku', 'model:claude:default', 'model:codex:default']);
    expect(k.map(r => r.hint)).toEqual(['most capable', 'balanced', 'fastest', undefined, undefined]);
    expect(k.filter(r => r.checked).map(r => r.id)).toEqual(['model:claude:opus']);
  });
  it('checks Claude\'s default, or Codex\'s', () => {
    expect(kids({ ...base, model: undefined }).filter(r => r.checked).map(r => r.id)).toEqual(['model:claude:default']);
    expect(kids({ ...base, agent: 'codex', model: undefined }).filter(r => r.checked).map(r => r.id)).toEqual(['model:codex:default']);
  });
  it('an agent that is not ready is one row: not installed (disabled), or the way to sign in', () => {
    const k = kids({ ...base, avail: { claude: 'ok', codex: 'missing' } });
    expect(k.at(-1)).toMatchObject({ id: 'model:codex:default', disabled: true, hint: 'not installed' });
    const none = kids({ ...base, avail: { claude: 'missing', codex: 'signin' }, agent: 'codex' });
    expect(none).toEqual([
      { id: 'model:claude:default', label: 'Claude Code', hint: 'not installed', disabled: true },
      { id: 'signin:codex', label: 'Sign in to Codex…' },
    ]);
  });
  it('while the person signs in: the row cancels it, the other one waits, and the header says where', () => {
    const s: MenuState = { ...base, avail: { claude: 'signin', codex: 'signin' }, signingIn: 'codex' };
    expect(kids(s)).toEqual([{ id: 'signin:claude', label: 'Sign in to Claude Code…', disabled: true }, { id: 'signin-cancel', label: 'Cancel sign-in', hint: 'Codex' }]);
    expect(buildMenu(s)).toMatchObject({ state: 'Sign in to Codex in your browser', kind: 'busy' });
  });
});

describe('the Speech model row', () => {
  const kids = (st: MenuState) => rows(find(buildMenu(st), 'speech').children!);
  it('shows the model in use as its hint, and lists the models most accurate first', () => {
    expect(find(buildMenu(base), 'speech').hint).toBe('Parakeet 0.6B v3');
    expect(kids(base)[0]).toEqual({ id: 'speech:parakeet-0.6b', label: 'Parakeet 0.6B v3', hint: '25 languages, most accurate', checked: true });
  });
  it('one that is not installed carries its size in the label, with a Download row under it', () => {
    expect(kids(base).slice(1)).toEqual([
      { id: 'speech-info:parakeet-110m', label: 'Parakeet 110M · 108 MB', hint: 'English only, smaller, faster', disabled: true },
      { id: 'speech-get:parakeet-110m', label: 'Download 108 MB' },
    ]);
  });
  it('an installed second model is a row to choose, checked when it is the one in use', () => {
    const both = { ...base, speech: base.speech.map(m => ({ ...m, installed: true })), speechCurrent: 'parakeet-110m' };
    expect(kids(both).map(r => [r.id, !!r.checked])).toEqual([['speech:parakeet-0.6b', false], ['speech:parakeet-110m', true]]);
    expect(find(buildMenu(both), 'speech').hint).toBe('Parakeet 110M');
  });
  it('is left out when the session has no models to offer', () => {
    expect(rows(buildMenu({ ...base, speech: [] }).items).map(r => r.id)).not.toContain('speech');
  });
});

describe('the voice rows', () => {
  it('the wake word is checked when on, unchecked when off', () => {
    expect(find(buildMenu(base), 'wake:toggle')).toMatchObject({ checked: true });
    expect(find(buildMenu({ ...base, wakeOn: false }), 'wake:toggle').checked).toBeUndefined();
  });
  it('it is disabled, with a reason, when the PC is too slow', () => {
    expect(find(buildMenu({ ...base, wakeOn: false, wakeCan: false, wakeTooSlow: true }), 'wake:toggle')).toMatchObject({ disabled: true, hint: 'PC too slow' });
  });
  it('microphones: the default is marked, the chosen one is checked (the default when none is chosen)', () => {
    const k = rows(find(buildMenu(base), 'mic').children!);
    expect(k).toEqual([{ id: 'mic:0', label: 'Headset', hint: 'default', checked: true }, { id: 'mic:1', label: 'Webcam' }]);
    expect(rows(find(buildMenu({ ...base, mic: 'Webcam' }), 'mic').children!).filter(r => r.checked).map(r => r.id)).toEqual(['mic:1']);
    expect(rows(find(buildMenu({ ...base, mic: 'Gone' }), 'mic').children!).filter(r => r.checked).map(r => r.id)).toEqual(['mic:0']);
  });
  it('no microphone found is one disabled row', () => {
    expect(find(buildMenu({ ...base, mics: [] }), 'mic').children).toEqual([{ id: 'mic:none', label: 'No microphone found', disabled: true }]);
  });
  it('Change hotkey shows the current one', () => {
    expect(find(buildMenu(base), 'hotkey:change')).toMatchObject({ label: 'Change hotkey…', hint: 'Ctrl+Win' });
  });
});

// ── the session: the menu it sends, and what each chosen row does ──

const tick = () => new Promise(r => setImmediate(r));
class Mic1 implements Mic { chunk: ((s: Float32Array) => void) | null = null; stopped = false; device: number | undefined; start(cb: (s: Float32Array) => void) { this.chunk = cb; } stop() { this.stopped = true; } }
class Link1 implements Link {
  menus: Menu[] = []; pills: PillState[] = []; lines_: PillLine[][] = [];
  onCard?: (c: CardInfo) => void; onCardEnd?: (id: number) => void; onStep?: (t: string) => void; onChoose?: (id: string) => void; onHeld?: (on: boolean) => void;
  pill(s: PillState) { this.pills.push(s); } level() { /* */ } lines(l: PillLine[]) { this.lines_.push(l); } answer() { /* */ }
  menu(m: Menu) { this.menus.push(m); }
  asked: [string, string[]][] = [];
  pick: string | null = 'Send';
  async ask(message: string, choices: string[]) { this.asked.push([message, choices]); return this.pick; }
  get last() { return this.menus.at(-1)!; }
  get said() { return (this.lines_.at(-1) ?? []).map(l => l.t); }
}
const agentFake: VoiceAgent = { followUps: true, runId: 'r', send: () => new Promise(() => undefined), abort() { /* */ }, close() { /* */ } };

function setup(over: { menu?: Partial<MenuDeps>; mics?: MicDevice[]; hook?: Partial<Hook>; wakeCheck?: Promise<boolean> | null; startDormant?: boolean; learn?: ConstructorParameters<typeof VoiceSession>[0]['learn']; report?: () => Promise<string> } = {}) {
  const link = new Link1();
  const lines: string[] = [];
  const mics: Mic1[] = [];
  const saved: Partial<RealtimeConfig>[] = [];
  const devices: MicDevice[] = over.mics ?? [{ index: 0, name: 'Headset', isDefault: true }, { index: 3, name: 'Webcam', isDefault: false }];
  const switched: [string, string | undefined][] = [];
  const quit = vi.fn();
  const menu: MenuDeps = { agent: 'claude', model: 'sonnet', avail: { claude: 'ok', codex: 'ok' }, wake: true,
    switchAgent: (a, m) => { switched.push([a, m]); return true; }, save: p => saved.push(p), quit, ...over.menu };
  const hook: Hook = { start() { /* */ }, stop() { /* */ }, ...over.hook };
  const session = new VoiceSession({ hook, newMic: device => { const m = new Mic1(); m.device = device; mics.push(m); return m; }, mics: () => devices,
    recognizer: { transcribe: async () => '' }, agent: agentFake, link, menu, learn: over.learn, report: over.report, out: l => lines.push(l), hotkeyLabel: 'Ctrl+Win', platform: 'win32',
    wakeCheck: over.wakeCheck === null ? undefined : over.wakeCheck ?? Promise.resolve(true), startDormant: over.startDormant ?? true, postRollMs: 0 });
  return { session, link, lines, mics, saved, switched, quit, devices, choose: (id: string) => link.onChoose!(id) };
}

describe('signing in from the menu', () => {
  /** A sign-in the test finishes by hand. */
  function signing(over: Partial<MenuDeps> = {}) {
    const asked: string[] = []; let finish!: (a: 'ok' | 'signin') => void; let signal!: AbortSignal;
    const t = setup({ menu: { avail: { claude: 'ok', codex: 'signin' }, ...over,
      signIn: (agent, s) => { asked.push(agent); signal = s; return new Promise(res => { finish = res; s.addEventListener('abort', () => res('signin')); }); } } });
    t.session.start();
    const ids = () => rows(find(t.link.last, 'model').children!).map(r => r.id);
    return { ...t, asked, ids, finish: (a: 'ok' | 'signin') => finish(a), signal: () => signal };
  }
  it('opens the sign-in once, then uses that agent with its default model, saved', async () => {
    const t = signing();
    t.choose('signin:codex'); t.choose('signin:codex');
    expect(t.asked).toEqual(['codex']);
    expect(t.ids()).toContain('signin-cancel');
    expect(t.switched).toEqual([]);
    t.finish('ok'); await tick();
    expect(t.switched).toEqual([['codex', undefined]]);
    expect(t.saved).toEqual([{ agent: 'codex', model: undefined }]);
    expect(t.lines.slice(-3)).toEqual(['Sign in to Codex in your browser.', 'Signed in to Codex.', 'Model: Codex default.']);
    expect(find(t.link.last, 'model').hint).toBe('Codex default');
  });
  it('one that does not finish changes nothing, says so, and can be tried again', async () => {
    const t = signing();
    t.choose('signin:codex'); t.finish('signin'); await tick();
    expect(t.lines.at(-1)).toBe('The Codex sign-in did not finish. Try again from the menu, or run `clawdcursor doctor`.');
    expect(t.switched).toEqual([]); expect(t.saved).toEqual([]);
    expect(t.ids()).toContain('signin:codex');
    t.choose('signin:codex');
    expect(t.asked).toHaveLength(2);
  });
  it('Cancel ends it, and so does the end of realtime', async () => {
    const t = signing();
    t.choose('signin:codex'); t.choose('signin-cancel'); await tick();
    expect(t.signal().aborted).toBe(true);
    expect(t.lines.at(-1)).toBe('Sign-in cancelled.');
    t.choose('signin:codex'); expect(t.signal().aborted).toBe(false);
    t.session.shutdown();
    expect(t.signal().aborted).toBe(true);
  });
  it('one nobody finishes is ended after five minutes', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const t = signing();
      t.choose('signin:codex');
      vi.advanceTimersByTime(SIGN_IN_MS - 1); expect(t.signal().aborted).toBe(false);
      vi.advanceTimersByTime(1); expect(t.signal().aborted).toBe(true);
      await tick();
      expect(t.lines.at(-1)).toMatch(/did not finish/);
    } finally { vi.useRealTimers(); }
  });
  it('another model chosen meanwhile is kept', async () => {
    const t = signing();
    t.choose('signin:codex'); t.choose('model:claude:opus'); t.finish('ok'); await tick();
    expect(t.switched).toEqual([['claude', 'opus']]);
    expect(t.lines.at(-1)).toBe('Signed in to Codex.');
    expect(t.ids()).toContain('model:codex:default');
  });
  it('the agent in use, signed out while it ran, starts again on the new sign-in with its model', async () => {
    const t = signing({ avail: { claude: 'signin', codex: 'ok' } });
    t.choose('signin:claude'); t.finish('ok'); await tick();
    expect(t.switched).toEqual([['claude', 'sonnet']]);
    expect(t.saved).toEqual([]);
  });
  it('an agent that is ready or not installed has no sign-in to start', () => {
    const t = signing({ avail: { claude: 'ok', codex: 'missing' } });
    t.choose('signin:codex'); t.choose('signin:claude'); t.choose('signin:x');
    expect(t.asked).toEqual([]);
  });
});

describe('the session sends the menu', () => {
  it('at start, built from its state', async () => {
    const t = setup();
    t.session.start(); await tick();
    expect(t.link.menus.length).toBeGreaterThan(0);
    expect(t.link.last.state).toBe("Dormant · say 'hey realtime'");
    expect(find(t.link.last, 'model').hint).toBe('Sonnet 5.5');
  });
  it('again when something changes, not when nothing did', async () => {
    const t = setup({ startDormant: false });
    t.session.start();
    const n = t.link.menus.length;
    t.link.onStep!('Typing in Edge');   // not running: the header does not change
    expect(t.link.menus.length).toBe(n);
    t.link.onHeld!(true);
    expect(t.link.last.state).toBe('Paused');
    expect(rows(t.link.last.items).map(r => r.id)).toContain('resume');
    t.link.onHeld!(false);
    expect(t.link.last.state).toBe('Ready');
  });
  it('a card makes it say it waits for the person', async () => {
    const t = setup({ startDormant: false });
    t.session.start();
    t.link.onCard!({ id: 1, message: 'Send it?' });
    expect(t.link.last).toMatchObject({ state: 'Waiting for you', kind: 'busy' });
    t.link.onCardEnd!(1);
    expect(t.link.last.state).not.toBe('Waiting for you');
  });
  it('a lost microphone says so, offers the fix, and the fix tries again at once', async () => {
    const t = setup({ startDormant: true });
    t.session.start();
    const m = t.mics[0];
    (m as unknown as Mic).onLost!('unplugged');
    expect(t.link.last).toMatchObject({ state: 'Microphone lost', kind: 'warn' });
    expect(t.link.last.items[0]).toMatchObject({ id: 'fix:mic', fix: true });
    t.choose('fix:mic');
    await new Promise(r => setTimeout(r, 5));
    expect(t.mics).toHaveLength(2);
    expect(t.link.last.state).not.toBe('Microphone lost');
    t.mics[1].chunk!(new Float32Array(1600));   // back once it delivers audio
    expect(t.lines.some(l => /Microphone is back/.test(l))).toBe(true);
  });
});

describe('the Lessons row', () => {
  it('shows how many lessons there are and opens the file when chosen; it is not there without the feature', () => {
    const open = vi.fn();
    const t = setup({ learn: { count: () => 3, open, save: () => undefined, review: () => ({ done: new Promise(() => undefined), cancel: () => undefined }) } });
    t.session.start();
    expect(find(t.link.last, 'lessons:open').label).toBe('Lessons (3)');
    t.choose('lessons:open');
    expect(open).toHaveBeenCalledTimes(1);
    const none = setup();
    none.session.start();
    expect(rows(none.link.last.items).map(r => r.id)).not.toContain('lessons:open');
  });
});

describe('the Send report row', () => {
  const card = 'Realtime would like to send a report to the clawdcursor team. Resume sends it, End task cancels. It has what you asked realtime, each step\'s name, time and error code, and its lessons. No screenshots or screen text.';
  it('is there when reports can be sent; choosing it asks first and sends only on Send; the line is shown', async () => {
    const report = vi.fn(async () => '✓ Report sent. Thank you! (id abcdef12)');
    const t = setup({ report });
    t.session.start();
    expect(find(t.link.last, 'report:send').label).toBe('Send report…');
    t.choose('report:send');
    await new Promise(r => setTimeout(r, 5));
    expect(t.link.asked).toEqual([[card, ['Send', 'Cancel']]]);
    expect(report).toHaveBeenCalledTimes(1);
    expect(t.lines).toEqual(['Sending report…', '✓ Report sent. Thank you! (id abcdef12)']);
  });
  it('the card reads as realtime\'s own question and fits the link\'s 400-character limit', () => {
    expect(card.startsWith('Realtime would like to send a report')).toBe(true);
    expect(card).not.toMatch(/the agent/i);
    expect(card.length).toBeLessThanOrEqual(400);
  });
  it('Cancel, or a card that was ended, sends nothing', async () => {
    const report = vi.fn(async () => 'x');
    const t = setup({ report });
    t.session.start();
    t.link.pick = 'Cancel'; t.choose('report:send'); await new Promise(r => setTimeout(r, 5));
    t.link.pick = null; t.choose('report:send'); await new Promise(r => setTimeout(r, 5));
    expect(report).not.toHaveBeenCalled();
    expect(t.lines).toEqual(['Report not sent.', 'Report not sent.']);
  });
  it('no row without the feature; a second press while the card is up does nothing', async () => {
    const none = setup(); none.session.start();
    expect(rows(none.link.last.items).map(r => r.id)).not.toContain('report:send');
    let open: (c: string | null) => void = () => undefined;
    const t = setup({ report: async () => 'sent' });
    t.link.ask = (m: string, c: string[]) => { t.link.asked.push([m, c]); return new Promise(res => { open = res; }); };
    t.session.start();
    t.choose('report:send'); t.choose('report:send');
    expect(t.link.asked).toHaveLength(1);
    open('Send'); await new Promise(r => setTimeout(r, 5));
    expect(t.lines).toContain('sent');
    // a failed send shows the cross line
    const f = setup({ report: async () => "✗ Couldn't send the report (timed out). Saved at /x/y.json." });
    f.session.start(); f.choose('report:send'); await new Promise(r => setTimeout(r, 5));
    expect(f.lines).toEqual(['Sending report…', "✗ Couldn't send the report (timed out). Saved at /x/y.json."]);
  });
});

describe('choosing a model', () => {
  it('switches to it for the next request, saves it and says so', () => {
    const t = setup();
    t.session.start();
    t.choose('model:claude:opus');
    expect(t.switched).toEqual([['claude', 'opus']]);
    expect(t.saved).toEqual([{ agent: 'claude', model: 'opus' }]);
    expect(t.lines).toContain('Model: Opus 5.5.');
    expect(find(t.link.last, 'model').hint).toBe('Opus 5.5');
  });
  it('Codex, and an agent\'s default (no model)', () => {
    const t = setup();
    t.session.start();
    t.choose('model:codex:default');
    t.choose('model:claude:default');
    expect(t.saved).toEqual([{ agent: 'codex', model: undefined }, { agent: 'claude', model: undefined }]);
    expect(t.lines).toContain('Model: Codex default.');
    expect(t.lines).toContain("Model: Claude Code's default.");
  });
  it('a model Codex offers: listed once it is known, chosen and saved like any other', () => {
    const codexModels: NonNullable<MenuDeps['codexModels']> = { list: [] };
    const t = setup({ menu: { codexModels } });
    t.session.start();
    const ids = () => rows(find(t.link.last, 'model').children!).map(r => r.id).filter(i => i.startsWith('model:codex'));
    expect(ids()).toEqual(['model:codex:default']);
    t.choose('model:codex:gpt-fast');
    expect(t.switched).toEqual([]);   // not offered yet
    codexModels.list = [{ alias: 'gpt-best', label: 'GPT Best', hint: 'x'.repeat(200) }, { alias: 'gpt-fast', label: 'GPT Fast' }];
    codexModels.changed!();
    expect(ids()).toEqual(['model:codex:gpt-best', 'model:codex:gpt-fast', 'model:codex:default']);
    t.choose('model:codex:gpt-fast');
    expect(t.switched).toEqual([['codex', 'gpt-fast']]);
    expect(t.saved).toEqual([{ agent: 'codex', model: 'gpt-fast' }]);
    expect(rows(find(t.link.last, 'model').children!).filter(r => r.checked).map(r => r.id)).toEqual(['model:codex:gpt-fast']);
  });
  it('the pill lists the first five of Codex\'s models', () => {
    const list = Array.from({ length: 8 }, (_, i) => ({ alias: `m${i}`, label: `M${i}` }));
    const ids = rows(find(buildMenu({ ...base, codexModels: list }), 'model').children!).map(r => r.id).filter(i => i.startsWith('model:codex'));
    expect(ids).toEqual(['model:codex:m0', 'model:codex:m1', 'model:codex:m2', 'model:codex:m3', 'model:codex:m4', 'model:codex:default']);
  });
  it('the one already in use changes nothing', () => {
    const t = setup();
    t.session.start();
    t.choose('model:claude:sonnet');
    expect(t.switched).toEqual([]);
    expect(t.saved).toEqual([]);
  });
  it('an agent that is not installed, an unknown model and a bad id do nothing (the first says why)', () => {
    const t = setup({ menu: { avail: { claude: 'ok', codex: 'missing' } } });
    t.session.start();
    t.choose('model:codex:default'); t.choose('model:claude:gpt'); t.choose('model:codex:fast'); t.choose('model:x:y'); t.choose('model');
    expect(t.switched).toEqual([]);
    expect(t.lines).toEqual(['Codex is not installed.']);
  });
  it('when the switch cannot be made, nothing is saved', () => {
    const t = setup({ menu: { switchAgent: () => false } });
    t.session.start();
    t.choose('model:claude:haiku');
    expect(t.saved).toEqual([]);
  });
});

describe('the wake word row', () => {
  it('off: saved, the mic that only listened for the wake word closes, tap or hold only', () => {
    const t = setup();
    t.session.start();
    expect(t.mics).toHaveLength(1);
    t.choose('wake:toggle');
    expect(t.saved).toEqual([{ wake: false }]);
    expect(t.mics[0].stopped).toBe(true);
    expect(find(t.link.last, 'wake:toggle').checked).toBeUndefined();
    expect(t.link.last.state).toBe('Ready');
    expect(t.lines).toContain('Wake word off. Tap Ctrl+Win to talk.');
  });
  it('on again: saved, the mic opens dormant', async () => {
    const t = setup({ menu: { wake: false }, startDormant: false });
    t.session.start();
    expect(t.mics).toHaveLength(0);
    t.choose('wake:toggle');
    expect(t.saved).toEqual([{ wake: undefined }]);
    expect(t.mics).toHaveLength(1);
    expect(find(t.link.last, 'wake:toggle').checked).toBe(true);
    expect(t.link.last.state).toBe("Dormant · say 'hey realtime'");
  });
  it('a PC that is too slow cannot turn it on: the row is disabled and the choice only says so', async () => {
    const t = setup({ menu: { wake: false }, startDormant: false, wakeCheck: Promise.resolve(false) });
    t.session.start(); await tick();
    expect(find(t.link.last, 'wake:toggle')).toMatchObject({ disabled: true, hint: 'PC too slow' });
    t.choose('wake:toggle');
    expect(t.saved).toEqual([]);
    expect(t.mics).toHaveLength(0);
  });
  it('while it is off, going dormant closes the mic instead', async () => {
    const t = setup({ startDormant: false, menu: { wake: false } });
    t.session.start();
    t.session.onKey('down'); await tick();
    t.session.onKey('up');   // a tap: hands-free
    expect(t.mics.some(m => !m.stopped)).toBe(true);
    t.session.onKey('down'); t.session.onKey('up');   // tapped again: pause
    expect(t.mics.every(m => m.stopped)).toBe(true);
  });
});

describe('the microphone row', () => {
  it('uses the chosen device from the next open, and saves its name', () => {
    const t = setup({ startDormant: false });
    t.session.start();
    t.choose('mic:3');
    expect(t.saved).toEqual([{ mic: 'Webcam' }]);
    expect(t.lines).toContain('Microphone: Webcam.');
    t.session.onKey('arm');
    expect(t.mics.at(-1)!.device).toBe(3);
    expect(rows(find(t.link.last, 'mic').children!).filter(r => r.checked).map(r => r.id)).toEqual(['mic:3']);
  });
  it('an open microphone is reopened on the new device', () => {
    const t = setup();
    t.session.start();
    expect(t.mics[0].device).toBeUndefined();
    t.choose('mic:3');
    expect(t.mics[0].stopped).toBe(true);
    expect(t.mics).toHaveLength(2);
    expect(t.mics[1].device).toBe(3);
  });
  it('the saved device is used at start, found by name', () => {
    const t = setup({ menu: { mic: 'Webcam' } });
    t.session.start();
    expect(t.mics[0].device).toBe(3);
  });
  it('a device that has gone is refused', () => {
    const t = setup();
    t.session.start();
    t.choose('mic:9'); t.choose('mic:none');
    expect(t.saved).toEqual([]);
    expect(t.lines.filter(l => l === 'That microphone is gone.')).toHaveLength(2);
  });
});

describe('the hotkey row', () => {
  const withCapture = () => {
    let done: ((spec: string | null) => void) | null = null;
    const cancelled = vi.fn();
    const rebind = vi.fn();
    const t = setup({ hook: { capture: d => { done = d; return cancelled; }, rebind }, startDormant: false });
    t.session.start();
    return { t, rebind, cancelled, press: (spec: string | null) => done!(spec) };
  };
  it('asks for the keys, then uses them at once: checked, saved, re-armed', () => {
    const { t, rebind, press } = withCapture();
    t.choose('hotkey:change');
    expect(t.lines).toContain('Press the new hotkey (Esc cancels).');
    expect(t.link.last.state).toBe('Press the new hotkey (Esc cancels)');
    press('Ctrl+Alt+F9');
    expect(rebind).toHaveBeenCalledWith('Ctrl+Alt+F9');
    expect(t.saved).toEqual([{ hotkey: 'Ctrl+Alt+F9' }]);
    expect(t.lines).toContain('Hotkey: Ctrl+Alt+F9.');
    expect(find(t.link.last, 'hotkey:change').hint).toBe('Ctrl+Alt+F9');
    expect(t.link.last.state).toBe('Ready');
  });
  it('Escape cancels: nothing changes', () => {
    const { t, rebind, press } = withCapture();
    t.choose('hotkey:change'); press(null);
    expect(rebind).not.toHaveBeenCalled();
    expect(t.saved).toEqual([]);
    expect(t.lines).toContain('Hotkey unchanged.');
  });
  it('the refusals of `clawdcursor hotkey` apply: a bare key, one modifier, Ctrl+Alt+Space, a letter with one modifier; it keeps listening for the next chord', () => {
    for (const spec of ['A', 'Ctrl', 'Ctrl+Alt+Space', 'Ctrl+C', '']) {
      const { t, rebind, press } = withCapture();
      t.choose('hotkey:change'); press(spec);
      expect(rebind).not.toHaveBeenCalled();
      expect(t.saved).toEqual([]);
      expect(t.lines.some(l => l.startsWith('That cannot be the hotkey:'))).toBe(true);
      expect(find(t.link.last, 'hotkey:change').hint).toBe('Ctrl+Win');
      expect(t.link.last.state).toBe('Press the new hotkey (Esc cancels)');   // still waiting
      press('Ctrl+Alt+F9');                                                   // the next chord is taken
      expect(rebind).toHaveBeenCalledWith('Ctrl+Alt+F9');
      expect(t.saved).toEqual([{ hotkey: 'Ctrl+Alt+F9' }]);
    }
  });
  it('after a refusal Escape still cancels, and the 15 s start over', () => {
    vi.useFakeTimers();
    try {
      const { t, cancelled, press } = withCapture();
      t.choose('hotkey:change');
      vi.advanceTimersByTime(HOTKEY_CAPTURE_MS - 1000);
      press('A');
      vi.advanceTimersByTime(HOTKEY_CAPTURE_MS - 1000);   // 29 s after the start, 14 s after the refusal
      expect(t.lines).not.toContain('Hotkey unchanged.');
      press(null);
      expect(t.lines).toContain('Hotkey unchanged.');
      expect(t.link.last.state).toBe('Ready');
      vi.advanceTimersByTime(HOTKEY_CAPTURE_MS * 2);
      expect(t.lines.filter(l => l === 'Hotkey unchanged.')).toHaveLength(1);
      void cancelled;
    } finally { vi.useRealTimers(); }
  });
  it('a chord the hook has no key for is refused and the old one stays', () => {
    let asked = 0;
    const t = setup({ hook: { capture: d => { if (!asked++) setTimeout(() => d('Ctrl+Alt+F9')); return () => undefined; }, rebind() { throw new Error('This keyboard hook has no key named F9.'); } }, startDormant: false });
    t.session.start();
    t.choose('hotkey:change');
    return new Promise<void>(res => setTimeout(() => {
      expect(t.saved).toEqual([]);
      expect(t.lines.at(-1)).toBe('That cannot be the hotkey: This keyboard hook has no key named F9. Press another.');
      res();
    }, 5));
  });
  it('gives up after 15 s', () => {
    vi.useFakeTimers();
    try {
      const { t, cancelled } = withCapture();
      t.choose('hotkey:change');
      vi.advanceTimersByTime(HOTKEY_CAPTURE_MS - 1);
      expect(cancelled).not.toHaveBeenCalled();
      vi.advanceTimersByTime(2);
      expect(cancelled).toHaveBeenCalled();
      expect(t.lines).toContain('Hotkey unchanged.');
      expect(t.link.last.state).toBe('Ready');
    } finally { vi.useRealTimers(); }
  });
  it('a hook that cannot capture points to the command', () => {
    const t = setup({ startDormant: false });
    t.session.start();
    t.choose('hotkey:change');
    expect(t.lines).toContain('Change the hotkey with `clawdcursor hotkey`.');
  });
});

describe('Quit', () => {
  it('ends realtime the way Ctrl+C does', () => {
    const t = setup();
    t.session.start();
    t.choose('quit');
    expect(t.quit).toHaveBeenCalledTimes(1);
  });
  it('choices after shutdown, and unknown ids, do nothing', () => {
    const t = setup();
    t.session.start();
    t.choose('nonsense'); t.choose('pause'); t.choose('stop');
    t.session.shutdown();
    t.choose('quit');
    expect(t.quit).not.toHaveBeenCalled();
    expect(t.saved).toEqual([]);
  });
});
void SAMPLE_RATE;

describe('the speech model row, in the session', () => {
  type Speech = NonNullable<MenuDeps['speech']>;
  const models = [
    { id: 'parakeet-0.6b', label: 'Parakeet 0.6B v3', hint: '25 languages, most accurate', size: 488_251_891 },
    { id: 'parakeet-110m', label: 'Parakeet 110M', hint: 'English only, smaller, faster', size: 108_035_095 },
  ];
  const mk = (o: Partial<Speech> & { have?: string[] } = {}) => {
    const have = o.have ?? ['parakeet-0.6b'];
    const calls: string[] = [];
    let current = 'parakeet-0.6b';
    const speech: Speech = {
      get current() { return current; }, models, installed: () => have,
      download: async id => { calls.push(`download ${id}`); have.push(id); },
      ...o,
      switchTo: async id => { calls.push(`switch ${id}`); const r = o.switchTo ? await o.switchTo(id) : {}; current = id; return r; },
    };
    return { speech, calls, have };
  };
  const kids = (t: ReturnType<typeof setup>) => rows(find(t.link.last, 'speech').children!);

  it('the menu has the section: the current model, and the download row for the one that is not in place', () => {
    const t = setup({ menu: { speech: mk().speech } });
    t.session.start();
    expect(find(t.link.last, 'speech').hint).toBe('Parakeet 0.6B v3');
    expect(kids(t).map(r => r.id)).toEqual(['speech:parakeet-0.6b', 'speech-info:parakeet-110m', 'speech-get:parakeet-110m']);
  });
  it('choosing an installed model loads it, saves it, says so, and re-runs the wake check with it', async () => {
    const m = mk({ have: ['parakeet-0.6b', 'parakeet-110m'], switchTo: async () => ({ wake: Promise.resolve(false) }) });
    const t = setup({ menu: { speech: m.speech }, wakeCheck: Promise.resolve(true) });
    t.session.start(); await tick();
    expect(t.link.last.state).toBe("Dormant · say 'hey realtime'");
    t.choose('speech:parakeet-110m');
    expect(t.link.last.state).toBe('Loading speech model');
    await tick(); await tick();
    expect(t.saved).toEqual([{ speech: 'parakeet-110m' }]);
    expect(t.lines).toContain('Speech model: Parakeet 110M.');
    expect(find(t.link.last, 'speech').hint).toBe('Parakeet 110M');
    // the new model was too slow for the wake word: off, with the usual line, and the mic that only listened for it closes
    expect(t.lines).toContain('Wake word off: this PC is too slow for it; tap Ctrl+Win.');
    expect(find(t.link.last, 'wake:toggle')).toMatchObject({ disabled: true, hint: 'PC too slow' });
    expect(t.mics[0].stopped).toBe(true);
  });
  it('a faster model brings the wake word back after a slow one switched it off', async () => {
    const wakes = [Promise.resolve(false), Promise.resolve(true)];
    let n = 0;
    const m = mk({ have: ['parakeet-0.6b', 'parakeet-110m'], switchTo: async () => ({ wake: wakes[n++] }) });
    const t = setup({ menu: { speech: m.speech } });
    t.session.start(); await tick();
    t.choose('speech:parakeet-110m'); await tick(); await tick();
    expect(find(t.link.last, 'wake:toggle').disabled).toBe(true);
    t.choose('speech:parakeet-0.6b'); await tick(); await tick();
    expect(find(t.link.last, 'wake:toggle').disabled).toBeUndefined();
    expect(t.mics.at(-1)!.stopped).toBe(false);          // listening for the wake word again
    expect(t.link.last.state).toBe("Dormant · say 'hey realtime'");
  });
  it('the one in use, one that is not installed, and an unknown id do nothing', async () => {
    const m = mk();
    const t = setup({ menu: { speech: m.speech } });
    t.session.start();
    t.choose('speech:parakeet-0.6b'); t.choose('speech:parakeet-110m'); t.choose('speech:nope'); t.choose('speech');
    await tick();
    expect(m.calls).toEqual([]);
    expect(t.saved).toEqual([]);
    expect(t.lines).toEqual(['That speech model is not downloaded yet.']);
  });
  it('a model that cannot be loaded is said plainly, and the old one stays', async () => {
    const m = mk({ have: ['parakeet-0.6b', 'parakeet-110m'], switchTo: async () => { throw new Error('out of memory'); } });
    const t = setup({ menu: { speech: m.speech } });
    t.session.start();
    t.choose('speech:parakeet-110m'); await tick(); await tick();
    expect(t.lines).toContain('Could not load Parakeet 110M: out of memory');
    expect(t.saved).toEqual([]);
    expect(find(t.link.last, 'speech').hint).toBe('Parakeet 0.6B v3');
    expect(t.link.last.state).not.toBe('Loading speech model');
  });
  it('the confirmed download shows its percent in the header, then switches to the model when done', async () => {
    let release!: () => void;
    const have = ['parakeet-0.6b'];
    let progress!: (p: number) => void;
    const m = mk({ have, download: (id, p) => { progress = p; return new Promise<void>(res => { release = () => { have.push(id); res(); }; }); } });
    const t = setup({ menu: { speech: m.speech } });
    t.session.start();
    t.choose('speech-get:parakeet-110m');
    expect(t.link.last.state).toBe('Downloading speech model 0%');
    progress(45);
    expect(t.link.last).toMatchObject({ state: 'Downloading speech model 45%', kind: 'busy' });
    t.choose('speech-get:parakeet-110m');   // one at a time
    expect(t.lines).toContain('A speech model is already downloading.');
    release(); await tick(); await tick(); await tick();
    expect(t.lines).toContain('Downloaded Parakeet 110M.');
    expect(m.calls).toEqual(['switch parakeet-110m']);
    expect(t.saved).toEqual([{ speech: 'parakeet-110m' }]);
    expect(t.link.last.state).not.toMatch(/speech model/);
    expect(find(t.link.last, 'speech').hint).toBe('Parakeet 110M');
  });
  it('a failed download says why, nothing is switched or saved, and another may start', async () => {
    let fail = true;
    const m = mk({ download: async () => { if (fail) throw new Error('HTTP 503 from github.com.'); } });
    const t = setup({ menu: { speech: m.speech } });
    t.session.start();
    t.choose('speech-get:parakeet-110m'); await tick(); await tick();
    expect(t.lines).toContain('Could not download Parakeet 110M: HTTP 503 from github.com.');
    expect(t.saved).toEqual([]);
    expect(t.link.last.state).not.toMatch(/speech model/);
    fail = false;
    t.choose('speech-get:parakeet-110m'); await tick(); await tick(); await tick();
    expect(t.lines).toContain('Downloaded Parakeet 110M.');
  });
  it('download of one already in place just switches to it; an unknown id does nothing', async () => {
    const m = mk({ have: ['parakeet-0.6b', 'parakeet-110m'] });
    const t = setup({ menu: { speech: m.speech } });
    t.session.start();
    t.choose('speech-get:parakeet-110m'); t.choose('speech-get:nope'); await tick(); await tick();
    expect(m.calls).toEqual(['switch parakeet-110m']);
  });
});
