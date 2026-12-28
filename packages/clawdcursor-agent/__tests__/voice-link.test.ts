import { describe, it, expect, vi } from 'vitest';
import { createLink, deferredLink, type Link, type Wire } from '../src/voice/link';
import type { Menu } from '../src/voice/menu';

const TOKEN = 'k'.repeat(64);
function wire() {
  const sent: [string, Record<string, unknown>][] = [];
  let incoming: (m: string, p: Record<string, unknown>) => void = () => {};
  const w: Wire = { notify: (m, p) => { sent.push([m, p]); }, onNotification: fn => { incoming = fn; } };
  return { w, sent, push: (m: string, p: Record<string, unknown>) => incoming(m, p) };
}

describe('the realtime link', () => {
  it('every message out carries the token', () => {
    const x = wire();
    const link = createLink(x.w, TOKEN);
    link.pill('listening'); link.level(0.5); link.lines([{ t: 'On it.' }]); link.answer(4, { choice: 1 }); link.answer(4, { resume: true });
    expect(x.sent).toEqual([
      ['realtime/pill', { token: TOKEN, state: 'listening' }],
      ['realtime/level', { token: TOKEN, v: 0.5 }],
      ['realtime/lines', { token: TOKEN, lines: [{ t: 'On it.' }] }],
      ['realtime/answer', { token: TOKEN, id: 4, choice: 1 }],
      ['realtime/answer', { token: TOKEN, id: 4, resume: true }],
    ]);
  });
  it('a stopped request is told as realtime/requestEnd, with the token; through a link still starting it waits for nothing', async () => {
    const x = wire();
    const link = createLink(x.w, TOKEN);
    link.requestEnd!();
    expect(x.sent).toEqual([['realtime/requestEnd', { token: TOKEN }]]);
    const later = deferredLink(Promise.resolve(link));
    later.requestEnd!();                       // no server yet: nothing to withdraw
    expect(x.sent).toHaveLength(1);
    await Promise.resolve(); await Promise.resolve();
    later.requestEnd!();
    expect(x.sent).toHaveLength(2);
  });
  it('the words said so far in answer to a card go out as realtime/draft, and a line of realtime\'s own on it as realtime/note, with the token', () => {
    const x = wire();
    const link = createLink(x.w, TOKEN);
    link.draft!(4, 'Just say hi');
    link.note!(4, 'Was that a yes?');
    expect(x.sent).toEqual([['realtime/draft', { token: TOKEN, id: 4, text: 'Just say hi' }], ['realtime/note', { token: TOKEN, id: 4, text: 'Was that a yes?' }]]);
  });
  it('a card, its end and a step come in with the token; the same without it or with another is ignored', () => {
    const x = wire();
    const link = createLink(x.w, TOKEN);
    link.onCard = vi.fn(); link.onCardEnd = vi.fn(); link.onStep = vi.fn();
    x.push('realtime/card', { token: TOKEN, id: 2, message: 'Send it?', choices: ['Yes, send it', 'No'] });
    x.push('realtime/card', { token: 'z'.repeat(64), id: 3, message: 'forged' });
    x.push('realtime/card', { id: 4, message: 'no token' });
    x.push('realtime/step', { token: TOKEN, text: 'Typing in Edge' });
    x.push('realtime/step', { token: 'nope', text: 'forged step' });
    x.push('realtime/cardEnd', { token: TOKEN, id: 2 });
    x.push('notifications/progress', { token: TOKEN });
    expect(link.onCard).toHaveBeenCalledTimes(1);
    expect(link.onCard).toHaveBeenCalledWith({ id: 2, message: 'Send it?', choices: ['Yes, send it', 'No'] });
    expect(link.onStep).toHaveBeenCalledWith('Typing in Edge');
    expect(link.onStep).toHaveBeenCalledTimes(1);
    expect(link.onCardEnd).toHaveBeenCalledWith(2);
  });
});

describe('the pill menu on the link', () => {
  const menu: Menu = { title: 'clawdcursor realtime', state: 'Ready', kind: 'ok', items: [{ id: 'stop', label: 'Stop' }] };
  it('the menu goes out with the token, and again when the server was restarted', () => {
    const x = wire();
    const link = createLink(x.w, TOKEN);
    link.pill('idle'); link.menu(menu);
    x.sent.length = 0;
    link.resend!();
    expect(x.sent).toEqual([['realtime/pill', { token: TOKEN, state: 'idle' }], ['realtime/menu', { token: TOKEN, menu }]]);
  });
  it('a chosen row and the hold going on or off come in with the token only', () => {
    const x = wire();
    const link = createLink(x.w, TOKEN);
    link.onChoose = vi.fn(); link.onHeld = vi.fn();
    x.push('realtime/choose', { token: TOKEN, id: 'quit' });
    x.push('realtime/choose', { token: 'z'.repeat(64), id: 'forged' });
    x.push('realtime/choose', { id: 'forged' });
    x.push('realtime/choose', { token: TOKEN, id: 5 });
    x.push('realtime/held', { token: TOKEN, on: true });
    x.push('realtime/held', { token: TOKEN, on: 'yes' });
    expect(link.onChoose).toHaveBeenCalledTimes(1);
    expect(link.onChoose).toHaveBeenCalledWith('quit');
    expect(link.onHeld).toHaveBeenCalledTimes(1);
    expect(link.onHeld).toHaveBeenCalledWith(true);
  });
  it('the play button comes in with the token only', () => {
    const x = wire();
    const link = createLink(x.w, TOKEN);
    link.onListen = vi.fn();
    x.push('realtime/listen', { token: TOKEN });
    x.push('realtime/listen', { token: 'z'.repeat(64) });
    x.push('realtime/listen', {});
    expect(link.onListen).toHaveBeenCalledTimes(1);
  });
  it('before the server is up the last menu is kept and sent when it is; the handlers follow', async () => {
    const x = wire();
    let up!: (l: Link) => void;
    const link = deferredLink(new Promise(r => { up = r; }));
    link.menu(menu); link.menu({ ...menu, state: 'Listening' });
    const onChoose = vi.fn();
    link.onChoose = onChoose;
    const real = createLink(x.w, TOKEN);
    up(real);
    await new Promise(r => setImmediate(r));
    expect(x.sent).toEqual([['realtime/menu', { token: TOKEN, menu: { ...menu, state: 'Listening' } }]]);
    x.push('realtime/choose', { token: TOKEN, id: 'stop' });
    expect(onChoose).toHaveBeenCalledWith('stop');
  });
});

describe('asking a card of realtime\'s own', () => {
  it('ask sends realtime/ask with a ref; the matching asked (with the token) resolves it, a forged one does not', async () => {
    const x = wire();
    const link = createLink(x.w, TOKEN);
    const p = link.ask!('Send a report?', ['Send', 'Cancel']);
    expect(x.sent).toEqual([['realtime/ask', { token: TOKEN, ref: 1, message: 'Send a report?', choices: ['Send', 'Cancel'] }]]);
    x.push('realtime/asked', { token: 'z'.repeat(64), ref: 1, choice: 'Send' });
    x.push('realtime/asked', { token: TOKEN, ref: 1, choice: 'Cancel' });
    expect(await p).toBe('Cancel');
    const q = link.ask!('Again?', ['A', 'B']);
    x.push('realtime/asked', { token: TOKEN, ref: 2, choice: null });
    expect(await q).toBeNull();
  });
  it('the deferred link has no card to show until the server is up: null', async () => {
    expect(await deferredLink(new Promise(() => undefined)).ask!('Q?', ['A', 'B'])).toBeNull();
  });
});
