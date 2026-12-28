/**
 * The channel between `clawdcursor realtime` and its own clawdcursor server: on only for that run, every message carries
 * the run's token, and a card can be answered through it (by the person's voice) but not by anything else.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { attachRealtimeLink, handleRealtimeNotification, realtimeToken, type RealtimeTarget } from '../core/realtime-link';
import { pauseGate } from '../core/pause-gate';
import { controlBanner, sanitizeMenu } from '../core/banner';

const TOKEN = 'a'.repeat(64);
const target = () => {
  const t = { mic: vi.fn(), level: vi.fn(), lines: vi.fn(), menu: vi.fn(), answer: vi.fn(() => true) };
  return t as RealtimeTarget & typeof t;
};
const note = (method: string, params: Record<string, unknown> = {}, ...token: unknown[]) => ({ method: `realtime/${method}`, params: { token: token.length ? token[0] : TOKEN, ...params } });

describe('realtimeToken: only a realtime run has a channel', () => {
  it('needs the run id and a token of 32+ characters', () => {
    expect(realtimeToken({ CLAWDCURSOR_RUN_ID: 'r1', CLAWDCURSOR_RT_TOKEN: TOKEN })).toBe(TOKEN);
    expect(realtimeToken({ CLAWDCURSOR_RT_TOKEN: TOKEN })).toBeNull();
    expect(realtimeToken({ CLAWDCURSOR_RUN_ID: 'r1' })).toBeNull();
    expect(realtimeToken({ CLAWDCURSOR_RUN_ID: 'r1', CLAWDCURSOR_RT_TOKEN: 'short' })).toBeNull();
    expect(realtimeToken({})).toBeNull();
  });
});

describe('handleRealtimeNotification', () => {
  it('drives the pill and answers a card with a valid token', () => {
    const t = target();
    expect(handleRealtimeNotification(note('pill', { state: 'listening' }), TOKEN, t)).toBe(true);
    expect(handleRealtimeNotification(note('level', { v: 0.4 }), TOKEN, t)).toBe(true);
    expect(handleRealtimeNotification(note('lines', { lines: [{ t: 'On it.', d: true }, { nope: 1 }] }), TOKEN, t)).toBe(true);
    expect(handleRealtimeNotification(note('answer', { id: 3, choice: 1 }), TOKEN, t)).toBe(true);
    expect(handleRealtimeNotification(note('answer', { id: 3, reply: 'Adele' }), TOKEN, t)).toBe(true);
    expect(handleRealtimeNotification(note('answer', { id: 3, resume: true }), TOKEN, t)).toBe(true);
    expect(handleRealtimeNotification(note('answer', { id: 3, end: true }), TOKEN, t)).toBe(true);
    expect(t.mic).toHaveBeenCalledWith('listening');
    expect(t.level).toHaveBeenCalledWith(0.4);
    expect(t.lines).toHaveBeenCalledWith([{ t: 'On it.', d: true }]);
    expect(t.answer.mock.calls).toEqual([[3, { choice: 1 }], [3, { reply: 'Adele' }], [3, { resume: true }], [3, { end: true }]]);
  });
  it('realtime/draft shows the words said so far on the card: with the token, an id and a text; a target without it refuses', () => {
    const draft = vi.fn(() => true);
    const t = { ...target(), draft };
    expect(handleRealtimeNotification(note('draft', { id: 3, text: 'Just say hi' }), TOKEN, t)).toBe(true);
    expect(draft).toHaveBeenCalledWith(3, 'Just say hi');
    expect(handleRealtimeNotification(note('draft', { id: 3, text: 'x' }, 'wrong'), TOKEN, t)).toBe(false);
    expect(handleRealtimeNotification(note('draft', { id: '3', text: 'x' }), TOKEN, t)).toBe(false);
    expect(handleRealtimeNotification(note('draft', { id: 3 }), TOKEN, t)).toBe(false);
    expect(draft).toHaveBeenCalledTimes(1);
    expect(handleRealtimeNotification(note('draft', { id: 3, text: 'x' }), TOKEN, target())).toBe(false);
  });
  it('realtime/note puts a line of realtime\'s own on the card (an empty one takes it off): checked as a draft is', () => {
    const line = vi.fn(() => true);
    const t = { ...target(), note: line };
    expect(handleRealtimeNotification(note('note', { id: 3, text: 'Was that a yes?' }), TOKEN, t)).toBe(true);
    expect(handleRealtimeNotification(note('note', { id: 3, text: '' }), TOKEN, t)).toBe(true);
    expect(line.mock.calls).toEqual([[3, 'Was that a yes?'], [3, '']]);
    expect(handleRealtimeNotification(note('note', { id: 3, text: 'x' }, 'wrong'), TOKEN, t)).toBe(false);
    expect(handleRealtimeNotification(note('note', { id: 3 }), TOKEN, t)).toBe(false);
    expect(handleRealtimeNotification(note('note', { id: 3, text: 'x' }), TOKEN, target())).toBe(false);
    expect(line).toHaveBeenCalledTimes(2);
  });
  it('the real target: a spoken free reply answers a card that has options (it comes back as the reply, beside no choice), and a draft or a note only goes to the card that is up', async () => {
    const { bannerTarget } = await import('../core/realtime-link');
    pauseGate.__resetForTests();
    const shown = vi.spyOn(controlBanner, 'showPaused').mockImplementation(() => {});
    const running = vi.spyOn(controlBanner, 'showRunning').mockImplementation(() => {});
    const drafted = vi.spyOn(controlBanner, 'cardDraft').mockReturnValue(true);
    const noted = vi.spyOn(controlBanner, 'cardNote').mockReturnValue(true);
    try {
      expect(bannerTarget.draft!(1, 'no card is up')).toBe(false);
      const asked = pauseGate.requestWithReply({ message: 'Draw on checkerboard Paint?', choices: ['Draw on the checkerboard', 'Open a new blank canvas'] });
      await Promise.resolve();
      const id = pauseGate.current()!.id;
      expect(bannerTarget.draft!(id + 1, 'another card')).toBe(false);
      expect(bannerTarget.draft!(id, 'Use the canvas')).toBe(true);
      expect(drafted).toHaveBeenCalledWith('Use the canvas');
      expect(bannerTarget.note!(id + 1, 'another card')).toBe(false);
      expect(bannerTarget.note!(id, 'Was that a yes?')).toBe(true);
      expect(noted.mock.calls).toEqual([['Was that a yes?']]);
      expect(bannerTarget.answer(id, { reply: 'Use the canvas that is already open.' })).toBe(true);
      expect(await asked).toEqual({ outcome: 'replied', reply: 'Use the canvas that is already open.' });
    } finally { shown.mockRestore(); running.mockRestore(); drafted.mockRestore(); noted.mockRestore(); pauseGate.__resetForTests(); }
  });
  it('a missing, wrong or non-string token is ignored: nothing is driven, nothing answered', () => {
    const t = target();
    for (const token of [undefined, '', 'b'.repeat(64), 'a'.repeat(63), 12345, null]) {
      expect(handleRealtimeNotification(note('answer', { id: 1, resume: true }, token), TOKEN, t)).toBe(false);
      expect(handleRealtimeNotification(note('pill', { state: 'dormant' }, token), TOKEN, t)).toBe(false);
    }
    expect(handleRealtimeNotification({ method: 'realtime/answer', params: { id: 1, resume: true } }, TOKEN, t)).toBe(false);
    expect(t.answer).not.toHaveBeenCalled();
    expect(t.mic).not.toHaveBeenCalled();
  });
  it('other methods and malformed messages are ignored', () => {
    const t = target();
    expect(handleRealtimeNotification({ method: 'notifications/progress', params: { token: TOKEN } }, TOKEN, t)).toBe(false);
    expect(handleRealtimeNotification(note('unknown'), TOKEN, t)).toBe(false);
    expect(handleRealtimeNotification(note('pill', { state: 5 }), TOKEN, t)).toBe(false);
    expect(handleRealtimeNotification(note('answer', { id: 'x', resume: true }), TOKEN, t)).toBe(false);
    expect(handleRealtimeNotification(note('answer', { id: 1 }), TOKEN, t)).toBe(false);
    expect(t.answer).not.toHaveBeenCalled();
  });
});

describe('realtime/ask: a card of realtime\'s own', () => {
  it('shows the card through the target and sends back what was picked, or null', async () => {
    const t = target();
    const ask = vi.fn(async () => 'Send');
    (t as RealtimeTarget).ask = ask;
    const reply = vi.fn();
    expect(handleRealtimeNotification(note('ask', { ref: 7, message: 'Send a report?', choices: ['Send', 'Cancel'] }), TOKEN, t, reply)).toBe(true);
    await new Promise(r => setImmediate(r));
    expect(ask).toHaveBeenCalledWith('Send a report?', ['Send', 'Cancel']);
    expect(reply).toHaveBeenCalledWith('asked', { ref: 7, choice: 'Send' });
    (t as RealtimeTarget).ask = async () => { throw new Error('x'); };
    handleRealtimeNotification(note('ask', { ref: 8, message: 'Q?', choices: ['A', 'B'] }), TOKEN, t, reply);
    await new Promise(r => setImmediate(r));
    expect(reply).toHaveBeenLastCalledWith('asked', { ref: 8, choice: null });
  });
  it('needs the token and a sane card; a target without ask refuses it', () => {
    const t = target();
    (t as RealtimeTarget).ask = vi.fn(async () => null);
    expect(handleRealtimeNotification(note('ask', { ref: 1, message: 'Q?', choices: ['A', 'B'] }, 'wrong'), TOKEN, t)).toBe(false);
    for (const bad of [{ message: 'Q?', choices: ['A', 'B'] }, { ref: 1, choices: ['A', 'B'] }, { ref: 1, message: 'Q?', choices: ['A'] }, { ref: 1, message: 'Q?', choices: ['A', 5] }, { ref: 1, message: 'x'.repeat(401), choices: ['A', 'B'] }]) {
      expect(handleRealtimeNotification(note('ask', bad), TOKEN, t)).toBe(false);
    }
    expect(handleRealtimeNotification(note('ask', { ref: 1, message: 'Q?', choices: ['A', 'B'] }), TOKEN, target())).toBe(false);
  });
  it('the real target puts the plain Resume / End task card on the pause gate: Resume is the first choice, anything else none', async () => {
    const { bannerTarget } = await import('../core/realtime-link');
    const spy = vi.spyOn(pauseGate, 'requestWithReply').mockResolvedValue({ outcome: 'resumed' });
    expect(await bannerTarget.ask!('Q?', ['Send', 'Cancel'])).toBe('Send');   // the card's Resume button
    expect(spy).toHaveBeenCalledWith({ message: 'Q?' });                      // no choice buttons: no approve/deny on the pill
    spy.mockResolvedValue({ outcome: 'ended' });
    expect(await bannerTarget.ask!('Q?', ['Send', 'Cancel'])).toBeNull();
    spy.mockResolvedValue({ outcome: 'replied', reply: 'later' });
    expect(await bannerTarget.ask!('Q?', ['Send', 'Cancel'])).toBeNull();
    spy.mockRestore();
  });
});

describe('the pill menu', () => {
  const menu = { title: 'clawdcursor realtime', state: 'Ready', kind: 'ok', items: [
    { id: 'model', label: 'Model', hint: 'Opus 5.5', children: [{ id: 'model:claude:opus', label: 'Opus 5.5', checked: true }, { id: 'model:codex:default', label: 'Codex default', disabled: true, hint: 'not installed' }] },
    { line: true }, { id: 'stop', label: 'Stop' }] };
  it('realtime/menu goes to the pill with a valid token only, and only when it carries a menu', () => {
    const t = target();
    expect(handleRealtimeNotification(note('menu', { menu }), TOKEN, t)).toBe(true);
    expect(handleRealtimeNotification(note('menu', { menu }, 'wrong'), TOKEN, t)).toBe(false);
    expect(handleRealtimeNotification(note('menu', {}), TOKEN, t)).toBe(false);
    expect(handleRealtimeNotification(note('menu', { menu: 'x' }), TOKEN, t)).toBe(false);
    expect(t.menu).toHaveBeenCalledTimes(1);
  });
  it('sanitizeMenu keeps a good menu, cuts long text, and lists the ids the pill may answer with (not rows that have children)', () => {
    const m = sanitizeMenu({ ...menu, state: 'x'.repeat(100) })!;
    expect(m.menu.state).toHaveLength(60);
    expect([...m.ids].sort()).toEqual(['model:claude:opus', 'model:codex:default', 'stop']);
    expect(m.menu.items[1]).toEqual({ line: true });
  });
  it('sanitizeMenu drops anything malformed: a bad id, no label, a second level, a wrong kind, too many rows', () => {
    const bad = (items: unknown, over: Record<string, unknown> = {}) => sanitizeMenu({ ...menu, items, ...over });
    expect(bad([{ id: 'Bad Id', label: 'x' }])).toBeNull();
    expect(bad([{ id: 'a'.repeat(81), label: 'x' }])).toBeNull();
    expect(bad([{ id: 'a' }])).toBeNull();
    expect(bad([{ id: 'a', label: 'x', children: [{ id: 'b', label: 'y', children: [{ id: 'c', label: 'z' }] }] }])).toBeNull();
    expect(bad([{ id: 'a', label: 'x' }], { kind: 'loud' })).toBeNull();
    expect(bad(Array.from({ length: 31 }, (_, i) => ({ id: `r${i}`, label: 'x' })))).toBeNull();
    expect(sanitizeMenu(null)).toBeNull();
    expect(sanitizeMenu({ ...menu, title: '' })).toBeNull();
  });
  it('a row chosen on the pill reaches realtime as realtime/choose; an id that was not in the last menu, or is malformed, is dropped', async () => {
    const sent: { method: string; params: Record<string, unknown> }[] = [];
    const s = { server: { fallbackNotificationHandler: undefined as undefined | ((n: { method: string; params?: unknown }) => Promise<void>), notification: async (n: { method: string; params?: Record<string, unknown> }) => { sent.push({ method: n.method, params: n.params ?? {} }); } } };
    attachRealtimeLink(s, { CLAWDCURSOR_RUN_ID: 'r1', CLAWDCURSOR_RT_TOKEN: TOKEN }, target());
    const b = controlBanner as unknown as { rtMenuIds: Set<string>; menuChoice(id: string): void };
    b.rtMenuIds = new Set(['quit', 'model:claude:opus']);
    for (const id of ['quit', 'stop', 'STOP', 'quit; rm', '', 'x'.repeat(81), 'model:claude:opus']) b.menuChoice(id);
    await new Promise(r => setTimeout(r, 5));
    expect(sent.filter(n => n.method === 'realtime/choose').map(n => n.params)).toEqual([{ token: TOKEN, id: 'quit' }, { token: TOKEN, id: 'model:claude:opus' }]);
    controlBanner.__resetForTests();
  });
  it('the play button is told to realtime as realtime/listen', async () => {
    const sent: { method: string; params: Record<string, unknown> }[] = [];
    const s = { server: { fallbackNotificationHandler: undefined as undefined | ((n: { method: string; params?: unknown }) => Promise<void>), notification: async (n: { method: string; params?: Record<string, unknown> }) => { sent.push({ method: n.method, params: n.params ?? {} }); } } };
    attachRealtimeLink(s, { CLAWDCURSOR_RUN_ID: 'r1', CLAWDCURSOR_RT_TOKEN: TOKEN }, target());
    (controlBanner as unknown as { onListen: () => void }).onListen();
    await new Promise(r => setTimeout(r, 5));
    expect(sent).toEqual([{ method: 'realtime/listen', params: { token: TOKEN } }]);
    controlBanner.__resetForTests();
  });
  it('the hold going on or off (the pill\'s Pause) is told to realtime', async () => {
    const sent: { method: string; params: Record<string, unknown> }[] = [];
    const s = { server: { fallbackNotificationHandler: undefined as undefined | ((n: { method: string; params?: unknown }) => Promise<void>), notification: async (n: { method: string; params?: Record<string, unknown> }) => { sent.push({ method: n.method, params: n.params ?? {} }); } } };
    attachRealtimeLink(s, { CLAWDCURSOR_RUN_ID: 'r1', CLAWDCURSOR_RT_TOKEN: TOKEN }, target());
    const b = controlBanner as unknown as { rtMenuIds: Set<string>; menuChoice(id: string): void };
    b.rtMenuIds = new Set(['pause', 'resume']);
    controlBanner.holdEvent('held'); controlBanner.holdEvent('held'); controlBanner.holdEvent('resumed');
    await new Promise(r => setTimeout(r, 5));
    expect(sent.map(n => [n.method, n.params.on])).toEqual([['realtime/held', true], ['realtime/held', false]]);
    expect(sent.some(n => n.method === 'realtime/choose')).toBe(false);
    controlBanner.__resetForTests();
  });
});

describe('attachRealtimeLink', () => {
  const server = () => {
    const sent: { method: string; params: Record<string, unknown> }[] = [];
    const s = { server: { fallbackNotificationHandler: undefined as undefined | ((n: { method: string; params?: unknown }) => Promise<void>), notification: async (n: { method: string; params?: Record<string, unknown> }) => { sent.push({ method: n.method, params: n.params ?? {} }); } } };
    return { s, sent };
  };
  afterEach(() => { vi.restoreAllMocks(); });

  it('is off without a realtime run: no handler is installed', () => {
    const { s } = server();
    expect(attachRealtimeLink(s, {}, target())).toBe(false);
    expect(attachRealtimeLink(s, { CLAWDCURSOR_RUN_ID: 'r1' }, target())).toBe(false);
    expect(s.server.fallbackNotificationHandler).toBeUndefined();
  });
  it('is on for a realtime run: the handler takes the token\'s messages only', async () => {
    const { s } = server();
    const t = target();
    expect(attachRealtimeLink(s, { CLAWDCURSOR_RUN_ID: 'r1', CLAWDCURSOR_RT_TOKEN: TOKEN }, t)).toBe(true);
    await s.server.fallbackNotificationHandler!(note('answer', { id: 2, resume: true }));
    await s.server.fallbackNotificationHandler!(note('answer', { id: 2, resume: true }, 'wrong'));
    expect(t.answer).toHaveBeenCalledTimes(1);
  });
  it('tells realtime when a card goes up and comes down', async () => {
    const { s, sent } = server();
    attachRealtimeLink(s, { CLAWDCURSOR_RUN_ID: 'r1', CLAWDCURSOR_RT_TOKEN: TOKEN }, target());
    const ac = new AbortController();
    const done = pauseGate.requestWithReply({ message: 'Send it?', choices: ['Yes, send it', "No, don't"] }, { signal: ac.signal });
    await new Promise(r => setTimeout(r, 5));
    const card = sent.find(n => n.method === 'realtime/card');
    expect(card?.params).toMatchObject({ token: TOKEN, message: 'Send it?', choices: ['Yes, send it', "No, don't"] });
    ac.abort();
    await done;
    expect(sent.some(n => n.method === 'realtime/cardEnd' && n.params.id === card?.params.id)).toBe(true);
  });
});
