import { describe, it, expect } from 'vitest';
import { isInstruction, matchCard, startsMedia, stripWake } from '../src/voice/gate';
import { Thread } from '../src/voice/thread';
import type { CardInfo } from '../src/voice/link';

describe('stripWake', () => {
  it('takes "hey realtime" off the front, however it was transcribed', () => {
    expect(stripWake('Hey realtime, open paint')).toEqual({ text: 'open paint', woke: true });
    expect(stripWake('hey real time open paint')).toEqual({ text: 'open paint', woke: true });
    expect(stripWake('Hey Realtime.')).toEqual({ text: '', woke: true });
    expect(stripWake('open paint')).toEqual({ text: 'open paint', woke: false });
    expect(stripWake('they realtime is great')).toEqual({ text: 'they realtime is great', woke: false });
  });
});

describe('isInstruction: what hands-free acts on', () => {
  it.each([
    'open paint', 'please open notepad', 'search for cheap flights to Rome', 'write an email to Dana saying I am late', 'what time is it', 'what is on my screen',
    'can you summarize this page', 'pause', 'next song', 'volume up', 'close this window', 'okay, find the invoice from May', 'show me the downloads folder',
  ])('%s: yes', t => expect(isInstruction(t, { followUp: false })).toBe(true));
  it.each([
    "I'm walking down the street with my baby", 'and then she said she would call me back tomorrow', 'oh my god that is hilarious',
    'love me like you do', 'the weather has been so nice lately', 'yeah yeah', 'hmm', 'it was a long time ago when we first met in the city', '',
    'we should probably get dinner later tonight if you want to come along with us this time',
  ])('%s: no', t => expect(isInstruction(t, { followUp: false })).toBe(false));
  it('a long monologue is never an instruction, even if it starts with a verb', () => {
    expect(isInstruction(`open ${'word '.repeat(30)}`, { followUp: false })).toBe(false);
  });
  it('a short remark about the last task counts only just after it', () => {
    for (const t of ['make it bigger', 'and the second one too', 'now do the same for Dana', 'no, the other one']) {
      expect(isInstruction(t, { followUp: true })).toBe(true);
    }
    expect(isInstruction('and the second one too', { followUp: false })).toBe(false);
    expect(isInstruction('it was a really long time ago honestly speaking to be fair about it all now', { followUp: true })).toBe(false);
  });
});

describe('matchCard', () => {
  const card = (choices?: string[], input = false): CardInfo => ({ id: 1, message: 'q', ...(choices ? { choices } : {}), ...(input ? { input } : {}) });
  it('"yes" approves any card, an irreversible one too', () => {
    expect(matchCard('yes', card())).toEqual({ resume: true });
    expect(matchCard('Yes, go ahead.', card())).toEqual({ resume: true });
    expect(matchCard('yes', card(['Yes, send it', "No, don't"]))).toEqual({ choice: 0 });
    expect(matchCard('yes please', card(["Don't send", 'Send it now']))).toEqual({ choice: 1 });
    expect(matchCard('okay', card(['Keep both', 'Replace']))).toEqual({ choice: 0 });
  });
  it('"no" declines: ends a plain card, picks the negative choice', () => {
    expect(matchCard('no', card())).toEqual({ end: true });
    expect(matchCard('cancel', card())).toEqual({ end: true });
    expect(matchCard('no', card(['Yes, send it', "No, don't"]))).toEqual({ choice: 1 });
    expect(matchCard('no thanks', card(['Send it now', 'Cancel']))).toEqual({ choice: 1 });
  });
  it('picks by ordinal or number', () => {
    const c = card(['Adele - Hello', 'Adele - Skyfall', 'Adele - Rolling in the Deep']);
    expect(matchCard('the second one', c)).toEqual({ choice: 1 });
    expect(matchCard('number three', c)).toEqual({ choice: 2 });
    expect(matchCard('option 1', c)).toEqual({ choice: 0 });
    expect(matchCard('the fifth one', c)).toBeNull();
  });
  it('picks by what the option says, when that is unambiguous', () => {
    const c = card(['Adele - Hello', 'Adele - Skyfall', 'Taylor Swift - Anti-Hero']);
    expect(matchCard('Skyfall', c)).toEqual({ choice: 1 });
    expect(matchCard('the taylor swift one', c)).toEqual({ choice: 2 });
    expect(matchCard('Adele', c)).toBeNull();
    expect(matchCard('banana', c)).toBeNull();
  });
  it('a card with a text box takes anything else as the reply', () => {
    expect(matchCard('call it quarterly report', card(undefined, true))).toEqual({ reply: 'call it quarterly report' });
    expect(matchCard('banana', card(['A one', 'B two'], true))).toEqual({ reply: 'banana' });
    expect(matchCard('banana', card())).toBeNull();
    expect(matchCard('', card())).toBeNull();
  });
});

describe('startsMedia', () => {
  it('a request to play something', () => {
    for (const t of ['play some jazz on youtube', 'Play the new Adele album', 'please play a song', 'put on some music', 'listen to the radio']) expect(startsMedia(t)).toBe(true);
    for (const t of ['pause', 'open youtube', 'what is playing', 'display the playlist', 'play/pause']) expect(startsMedia(t)).toBe(false);
  });
});

describe('Thread: the last three lines, the older ones dimmed, fading', () => {
  it('shows three, dims all but the newest, and replaces a step with the next step', () => {
    let seen: { t: string; d?: boolean }[] = [];
    const th = new Thread(l => { seen = l; });
    th.add('you', 'You: open paint'); th.add('ack', 'On it.'); th.add('step', 'Opening Paint');
    expect(seen).toEqual([{ t: 'You: open paint', d: true }, { t: 'On it.', d: true }, { t: 'Opening Paint', d: false }]);
    th.add('step', 'Typing in Paint');
    expect(seen.map(l => l.t)).toEqual(['You: open paint', 'On it.', 'Typing in Paint']);
    th.add('done', 'Opened Paint.');
    expect(seen.map(l => l.t)).toEqual(['You: open paint', 'Opened Paint.']);   // steps and the ack end with the request
  });
  it('a done line fades after 8 s, an instant answer after 3 s', async () => {
    const { vi } = await import('vitest');
    vi.useFakeTimers();
    try {
      let seen: { t: string }[] = [];
      const th = new Thread(l => { seen = l; });
      th.add('done', 'Sent it.');
      vi.advanceTimersByTime(7900); expect(seen.map(l => l.t)).toEqual(['Sent it.']);
      vi.advanceTimersByTime(200); expect(seen).toEqual([]);
      th.add('instant', 'Opened Paint.');
      vi.advanceTimersByTime(2900); expect(seen.map(l => l.t)).toEqual(['Opened Paint.']);
      vi.advanceTimersByTime(200); expect(seen).toEqual([]);
    } finally { vi.useRealTimers(); }
  });
});
