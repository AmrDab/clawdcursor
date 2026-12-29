import { describe, it, expect } from 'vitest';
import { afterReaction, matchInstant, matchMedia } from '../src/voice/instant';
import { goesAhead, isInstruction, isLoneWord, isYesNo, leadOpen, matchCard, matchWake, maybeYes, onlyFiller, plainYes, seemsIncomplete, startsMedia, stripWake, whileRunning } from '../src/voice/gate';
import { DONE_FADE_MS, INSTANT_FADE_MS, Thread, rollMs } from '../src/voice/thread';
import type { CardInfo } from '../src/voice/link';
import { isStopWord } from '../src/voice/session';

describe('stripWake', () => {
  it('takes "hey realtime" off the front, however it was transcribed', () => {
    expect(stripWake('Hey realtime, open paint')).toEqual({ text: 'open paint', woke: true });
    expect(stripWake('hey real time open paint')).toEqual({ text: 'open paint', woke: true });
    expect(stripWake('Hey Realtime.')).toEqual({ text: '', woke: true });
    expect(stripWake('open paint')).toEqual({ text: 'open paint', woke: false });
    expect(stripWake('they realtime is great')).toEqual({ text: 'they realtime is great', woke: false });
  });
});

describe('stripWake: what a transcriber makes of "hey realtime"', () => {
  it('"in real time." and "real time," at the front are the wake phrase; a plain "real time" is not', () => {
    expect(stripWake('In real time. Open uh paint and draw a clock.')).toEqual({ text: 'Open uh paint and draw a clock.', woke: true });
    expect(stripWake('Real time, open paint')).toEqual({ text: 'open paint', woke: true });
    expect(stripWake('real time stock prices please')).toEqual({ text: 'real time stock prices please', woke: false });
    expect(stripWake('show me stocks in real time')).toEqual({ text: 'show me stocks in real time', woke: false });
  });
});

describe('fillers do not defeat the instant and media matchers', () => {
  const key = (c: { call: { args: Record<string, unknown> } } | null) => c?.call.args.combo;
  it('leading fillers, mid-sentence uh/um, trailing please and thanks', () => {
    expect(key(matchMedia('Okay, um pause.'))).toBe('playpause');
    expect(key(matchMedia('Great play.'))).toBe('playpause');
    expect(key(matchMedia('So, alright, next song please'))).toBe('nexttrack');
    expect(key(matchMedia('Hey realtime, pause'))).toBe('playpause');
    expect(matchInstant('Open uh chrome')?.call.args).toBeTruthy();
    expect(JSON.stringify(matchInstant('Open uh chrome')?.call)).toBe(JSON.stringify(matchInstant('open chrome')?.call));
    expect(JSON.stringify(matchInstant('Okay, um, open chrome, thanks.')?.call)).toBe(JSON.stringify(matchInstant('open chrome')?.call));
    expect(matchInstant('Open uh chrome')).not.toBeNull();
  });
  it('still refuses what it refused', () => {
    expect(matchMedia('okay yes pause')).toBeNull();
    expect(matchInstant('okay open chrome and send it')).toBeNull();
    expect(matchMedia('great play a song by Adele')).toBeNull();
  });
  it('the gate sees through them too', () => {
    expect(isInstruction('Um, alright, open paint', { followUp: false })).toBe(true);
    expect(isInstruction('um so yeah', { followUp: false })).toBe(false);
  });
});

describe('isInstruction: what hands-free acts on', () => {
  it.each([
    'open paint', 'please open notepad', 'search for cheap flights to Rome', 'write an email to Dana saying I am late', 'what time is it', 'what is on my screen',
    'can you summarize this page', 'could you open my calendar', 'will you close chrome', 'pause', 'next song', 'volume up', 'close this window', 'okay, find the invoice from May', 'show me the downloads folder',
  ])('%s: yes', t => expect(isInstruction(t, { followUp: false })).toBe(true));
  it.each([
    "I'm walking down the street with my baby", 'and then she said she would call me back tomorrow', 'oh my god that is hilarious',
    'love me like you do', 'the weather has been so nice lately', 'yeah yeah', 'hmm', 'it was a long time ago when we first met in the city', '',
    'we should probably get dinner later tonight if you want to come along with us this time',
    // the speaker about themselves, to someone in the room or to oneself (heard on a Mac while a task ran: "Can I go ahead?")
    'Can I go ahead?', 'could I borrow your charger', 'so can we leave now', 'would I need a coat', 'will we make it in time', 'should I call him back',
    'let me think', 'let me see what she sent', 'okay let me check',
  ])('%s: no', t => expect(isInstruction(t, { followUp: false })).toBe(false));
  it('the speaker about themselves is not a follow-up either', () => {
    for (const t of ['can I go ahead', 'let me see']) expect(isInstruction(t, { followUp: true })).toBe(false);
  });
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

describe('matchCard: options by name, near match and number; free replies', () => {
  const paint: CardInfo = { id: 1, message: 'Draw on checkerboard Paint?', choices: ['Draw on the checkerboard', 'Open a new blank canvas', 'Stop'] };
  it('an option is picked by its name at any length (2.6.0 took at most four words)', () => {
    expect(matchCard('Open a new blank canvas', paint)).toEqual({ choice: 1 });
    expect(matchCard('Draw on the checkerboard.', paint)).toEqual({ choice: 0 });
    expect(matchCard('open a new blank canvas please, thanks', paint)).toEqual({ choice: 1 });
    expect(matchCard('blank canvas', paint)).toEqual({ choice: 1 });
    expect(matchCard('Stop', paint)).toEqual({ choice: 2 });
  });
  it('a near match: a word split or run together, one letter off, or a longer form of it', () => {
    expect(matchCard('draw on the checker board', paint)).toEqual({ choice: 0 });
    expect(matchCard('a new blank canvass', paint)).toEqual({ choice: 1 });
    expect(matchCard('the checkerboards', paint)).toEqual({ choice: 0 });
    expect(matchCard('open a knew blank canvas', paint)).toEqual({ choice: 1 });   // the whole option, one letter off
    expect(matchCard('the top', paint)).toBeNull();                               // a short word must be exact: "top" is not "Stop"
  });
  it('the number: first to sixth, "number two", and the last one', () => {
    expect(matchCard('the second one', paint)).toEqual({ choice: 1 });
    expect(matchCard('number three', paint)).toEqual({ choice: 2 });
    expect(matchCard('the last one', paint)).toEqual({ choice: 2 });
    expect(matchCard('last', paint)).toEqual({ choice: 2 });
    expect(matchCard('at last he opened the second door', paint)).toBeNull();  // a number counts in a short answer only
  });
  it('an option named beside words that turn it round, or among many others, is not picked', () => {
    expect(matchCard('not the checkerboard', paint)).toBeNull();
    expect(matchCard("don't open a new blank canvas", paint)).toBeNull();
    expect(matchCard('anything but stop', paint)).toBeNull();
    expect(matchCard('send it to my mother instead', { id: 1, message: 'Send?', choices: ['Send', 'Discard'] })).toBeNull();
    expect(matchCard('I told him to stop calling me about the canvas for the school play', paint)).toBeNull();
  });
  it('words that name no option are the free reply when the session takes them as an answer, on a card with options or a text box', () => {
    const said = 'Use the canvas that is already open.';
    expect(matchCard(said, paint)).toBeNull();
    expect(matchCard(said, paint, true)).toEqual({ reply: said });
    expect(matchCard('not the checkerboard', paint, true)).toEqual({ reply: 'not the checkerboard' });
    expect(matchCard(said, { id: 2, message: 'Who to?', input: true }, true)).toEqual({ reply: said });
    expect(matchCard('yes, but only the first one', paint, true)).toEqual({ reply: 'yes, but only the first one' });   // not a yes: the agent reads it
  });
  it('a plain card (Resume / End task) takes no free reply', () => {
    expect(matchCard('I am still looking for my password', { id: 3, message: 'Sign in, then click Resume.' }, true)).toBeNull();
    expect(matchCard('yes', { id: 3, message: 'Sign in, then click Resume.' }, true)).toEqual({ resume: true });
  });
  it('an ordinal word picks an option only in a phrase that picks: "let me check first" picks nothing, on any card', () => {
    const card: CardInfo = { id: 1, message: 'Send it?', choices: ['Send', 'Cancel'] };
    for (const t of ['let me check first', 'first let me check', "I'll go first", 'you go first', 'do that first', 'wait a second']) expect(matchCard(t, card), t).toBe(null);
    for (const [t, at] of [['the first one', 0], ['First.', 0], ['the second one, please', 1], ['go with the second', 1], ['Uh, the 1st option', 0], ['option second', 1], ["I'll take the second", 1]] as const) expect(matchCard(t, card), t).toEqual({ choice: at });
  });
  const yesNo = (message: string, choices: string[] = ['Yes', 'No']): CardInfo => ({ id: 1, message, choices });
  it('maybeYes: a yes that says more than the card did, on a card whose yes is hard to take back', () => {
    const said = 'yes I think we should go to the cinema tonight';
    for (const c of [yesNo('Send it?'), yesNo('Email this to Dana?'), yesNo('Post the update to the team?'), yesNo('Delete 14 files?'), yesNo('Pay $40 to Acme?'), yesNo('Place the order?'),
      yesNo('Close without saving?'), yesNo('Ready?', ['Submit the form', 'Not yet']), { id: 1, message: 'Send this to Dana? Say what to change.', input: true }] as CardInfo[]) expect(maybeYes(said, c), c.message).toBe(true);
    for (const c of [yesNo('Draw on the checkerboard?'), yesNo('Which colour?', ['Red', 'Blue']), yesNo('Open the sender list?'), { id: 1, message: 'What should I send to Dana?', input: true }, { id: 1, message: 'Name the file?', input: true }] as CardInfo[]) expect(maybeYes(said, c), c.message).toBe(false);
    for (const c of [yesNo('Send it?'), yesNo('Send it?', ['Yes, send it', "No, don't"]), yesNo('Send it?', ['Send', 'Cancel'])]) {
      for (const t of ['Yes, but change the subject first.', 'yes change it to Friday', "yes I'll send her one", 'okay so where do you want to eat', 'I told her go ahead and book the table', 'yeah she said that yesterday', 'Sure, once you have fixed the date.']) expect(maybeYes(t, c), `${c.choices} ${t}`).toBe(true);
      for (const t of ['Yes.', 'Yes, please.', 'Go ahead.', 'Yes, go ahead and send it.', "yes that's fine, send it", 'the first one', 'sure', 'Yeah, sure.', 'No.', 'Change the subject to Friday.', "I'm not sure, read it to me first.", "don't do it yet, wait for Sam", 'I saw her yesterday', 'No, not that one, the other one.']) expect(maybeYes(t, c), `${c.choices} ${t}`).toBe(false);
    }
    expect(maybeYes("I'll send her", yesNo('Send it?', ['Send', 'Cancel']))).toBe(true);       // names the option by accident
    expect(maybeYes("I'd delete that", yesNo('Delete 14 files?', ['Keep', 'Delete']))).toBe(true);
    expect(maybeYes('yes, send this email to Dana', yesNo('Send this email to Dana?'))).toBe(false);   // all of it is on the card
    expect(maybeYes('keep it, I think', yesNo('Delete 14 files?', ['Keep', 'Delete']))).toBe(false);   // the way out is never asked about
  });
  it('goesAhead and plainYes: the card\'s yes, by word, by name or by number', () => {
    const send = yesNo('Send it?', ['Yes, send it', "No, don't send it"]), del = yesNo('Delete 14 files?', ['Keep them', 'Delete']), drop = yesNo('Discard the draft?', ['Discard', 'Cancel']);
    expect([send, del, drop].map(c => [0, 1].map(choice => goesAhead({ choice }, c)))).toEqual([[true, false], [false, true], [true, false]]);
    expect([goesAhead({ resume: true }, send), goesAhead({ end: true }, send), goesAhead({ reply: 'yes' }, send), goesAhead(null, send)]).toEqual([true, false, false, false]);
    for (const t of ['Yes.', 'yeah', 'Sure.', 'okay', 'go ahead', 'Yes, send it.', 'the first one']) expect(plainYes(t, send), t).toBe(true);
    for (const t of ['No.', 'the second one', 'yeah no', 'um', 'Change the subject.', 'yes I think we should go to the cinema tonight']) expect(plainYes(t, send), t).toBe(false);
    expect([plainYes('yes', del), plainYes('delete', del), plainYes('keep them', del)]).toEqual([true, true, false]);
    expect(plainYes('y', send)).toBe(false); expect(plainYes('y', send, true)).toBe(true);   // typed only
    expect(plainYes('yes', { id: 1, message: 'Send it?', input: true })).toBe(true);
    expect(plainYes('no', { id: 1, message: 'Send it?', input: true })).toBe(false);
  });
  it('isYesNo: a yes or a no and nothing else, fillers aside; never a filler alone, an option, or a sentence', () => {
    for (const t of ['Sure.', 'Uh sure.', 'yes', 'Yeah!', 'okay', 'Um, okay.', 'OK', 'no', 'Nope.', 'yeah yeah', 'oh, sure']) expect(isYesNo(t), t).toBe(true);
    for (const t of ['', 'um', 'Uh.', 'uh, so', 'hmm, well', 'Finished.', 'Uh finished.', 'sure, the second one', 'yes but only the first', 'no thanks not now', 'sure sure sure sure sure']) expect(isYesNo(t), t).toBe(false);
  });
  it('onlyFiller: fillers alone or together answer nothing; a word of substance among them does', () => {
    for (const t of ['um', 'Um.', 'uh, okay', 'Okay.', 'um so', 'hmm, well', 'uh uh um']) expect(onlyFiller(t), t).toBe(true);
    for (const t of ['um, fifteen', 'okay, send it', 'yes', 'no', 'Dana']) expect(onlyFiller(t), t).toBe(false);
  });
});

describe('matchCard', () => {
  it('a lone y or n answers only when it was typed', () => {
    const c = () => ({ id: 1, message: 'ok?' });
    expect(matchCard('y', c())).toBeNull();
    expect(matchCard('n', c())).toBeNull();
    expect(matchCard('y', c(), false, true)).toEqual({ resume: true });
    expect(matchCard('n', c(), false, true)).toEqual({ end: true });
    expect(matchCard('y please', c(), false, true)).toEqual({ resume: true });
    expect(matchCard('yo', c(), false, true)).toBeNull();
  });

  it('an option that only shares words with what was said is not the answer; the one that is what was said is', () => {
    // Was: the option sharing the most words won ("Keep the old file" for "delete the old file").
    expect(matchCard('delete the old file', card(['Keep the old file', 'Delete all']))).toBeNull();
    expect(matchCard('blue', card(['Blue', 'Blue gray']))).toEqual({ choice: 0 });
    expect(matchCard('blue gray', card(['Blue', 'Blue gray']))).toEqual({ choice: 1 });
    expect(matchCard('gray', card(['Blue', 'Blue gray']))).toEqual({ choice: 1 });
    expect(matchCard('keep', card(['Keep the old file', 'Delete all']))).toEqual({ choice: 0 });
  });
  const card = (choices?: string[], input = false): CardInfo => ({ id: 1, message: 'q', ...(choices ? { choices } : {}), ...(input ? { input } : {}) });
  it('"yes" approves any card, an irreversible one too', () => {
    expect(matchCard('yes', card())).toEqual({ resume: true });
    expect(matchCard('Yes, go ahead.', card())).toEqual({ resume: true });
    expect(matchCard('yes', card(['Yes, send it', "No, don't"]))).toEqual({ choice: 0 });
    expect(matchCard('yes please', card(["Don't send", 'Send it now']))).toEqual({ choice: 1 });
    expect(matchCard('yeah', card(['Keep both', 'Replace']))).toEqual({ choice: 0 });
    expect(matchCard('do it', card())).toEqual({ resume: true });
    expect(matchCard('approve', card())).toEqual({ resume: true });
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
  it('a card with a text box takes a reply only while the hotkey is held', () => {
    const c = card(undefined, true);
    expect(matchCard('call it quarterly report', c, true)).toEqual({ reply: 'call it quarterly report' });
    expect(matchCard('call it quarterly report', c)).toBeNull();
    expect(matchCard('banana', card(['A one', 'B two'], true), true)).toEqual({ reply: 'banana' });
    expect(matchCard('yes', c)).toEqual({ resume: true });       // a short clear answer needs no hold
    expect(matchCard('banana', card())).toBeNull();
    expect(matchCard('', card())).toBeNull();
  });
  it('loose words and long speech never answer', () => {
    for (const t of ['okay', 'right', 'fine', 'good', 'done', 'go', 'sure', 'for', 'do', 'sounds good', 'yes I think so but let me check first', 'and then he said yes to the whole thing', 'that is correct', 'continue']) {
      expect(matchCard(t, card(['Yes, send it', "No, don't"])), t).toBeNull();
      expect(matchCard(t, card()), t).toBeNull();
    }
    expect(matchCard('no no no no no', card())).toBeNull();      // five words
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
  it('a line that rolls on the pill fades only after its roll: the last row is read as long as a short line is', async () => {
    const { vi } = await import('vitest');
    vi.useFakeTimers();
    try {
      for (const [kind, base] of [['done', DONE_FADE_MS], ['instant', INSTANT_FADE_MS]] as const) {
        let seen: { t: string }[] = [];
        const th = new Thread(l => { seen = l; });
        const long = 'word '.repeat(22).trim();   // 109 characters: three or four rows on the pill
        th.add(kind, long);
        expect(rollMs(long)).toBeGreaterThanOrEqual(109 * 60);   // every character gets its reading time
        vi.advanceTimersByTime(base + rollMs(long) - 100); expect(seen, kind).toHaveLength(1);
        vi.advanceTimersByTime(200); expect(seen, kind).toEqual([]);
      }
      expect(rollMs('Opened Paint.')).toBe(0);   // a line that fits one row is not kept longer
    } finally { vi.useRealTimers(); }
  });
});

describe('matchWake: the phrase at the start of what Parakeet heard', () => {
  const yes: [string, string, boolean][] = [   // [heard, what is left, said with a calling word]
    ['In real time.', '', false],
    ['Hey Ritan,', '', true],
    ['Hey, realtime', '', true],
    ['Hey real-time', '', true],
    ['A real time', '', true],
    ['Hey Rio time', '', true],
    ['hey realtime open paint', 'open paint', true],
    ['Hey realtime, open Paint.', 'open Paint.', true],
    ['um, hey realtime', '', true],
    ['Real time,', '', false],
    ['In real time. Open paint', 'Open paint', false],
    ['Hey, Rye-tan!', '', true],
    ['Hay reel time open notepad', 'open notepad', true],
    ['Heyrealtime', '', true],
    ['Hayrealtime.', '', true],
    ['Hey-realtime', '', true],
    ['Hirealtime', '', true],
    ['Heyrealtime open Paint', 'open Paint', true],
    ['Heyrealtime, open Paint', 'open Paint', true],
    ['um, heyrealtime open paint', 'open paint', true],
    ['Heyreeltime', '', true],
  ];
  it.each(yes)('%s', (heard, rest, called) => expect(matchWake(heard)).toEqual({ woke: true, rest, called }));
  it.each(['in real life', 'real time data is late', 'hey there', 'hey Ryan, lunch?', "it's time", 'hey Rita', 'Hey Rio, time to go', 'in real time we can see the data', 'the real time is five', 'open paint', 'they realtime is great', 'heyrealty', 'Heyrealty open paint', 'hirealtors', 'theyrealtime', ''])('not: %s', heard => {
    const m = matchWake(heard);
    expect(m.woke).toBe(false);
    expect(m.rest).toBe(heard);
  });
  it('a bare phrase followed by more words that is not a clear instruction is the caller\'s to drop (called is false)', () => {
    expect(matchWake('In real time. The data is late')).toMatchObject({ woke: true, called: false, rest: 'The data is late' });
  });
});

describe('isLoneWord', () => {
  it('"And then save it" is still a follow-up; a lone "And" never was one', () => {
    expect(isInstruction('And then save it', { followUp: true })).toBe(true);
    expect(isLoneWord('And')).toBe(true);
  });
  it.each(['Okay.', 'um', 'Yes', 'no!', 'Yeah,', 'hmm...', 'thank you', 'So', 'And', 'and.', 'But', 'Or', 'Then', 'Er', 'Uh,'])('%s', t => expect(isLoneWord(t)).toBe(true));
  it.each(['open paint', 'okay open paint', 'yes please do', 'what time is it', 'um okay', '', 'and then save it'])('not: %s', t => expect(isLoneWord(t)).toBe(false));
});

describe('seemsIncomplete', () => {
  it('is true for text that plainly stops mid-sentence', () => {
    for (const t of ['Okay, what kind of', 'open the', 'send it to', 'copy this and', 'um, open my', 'wait,', 'open the...', 'and then...']) expect(seemsIncomplete(t)).toBe(true);
  });
  it('is false for a finished request or one ending on a word that can end one', () => {
    for (const t of ['turn it on', 'zoom in', 'what time is it?', 'open notepad.', 'log in', 'call her', 'close that']) expect(seemsIncomplete(t)).toBe(false);
  });
});

describe('whileRunning: hands-free speech while a request runs', () => {
  it('a new instruction that stands on its own interrupts', () => {
    for (const t of ['open notepad', 'Open Notepad instead.', 'no, open the downloads folder', 'Wait, search for flights to Rome.', 'actually write an email to Sam', 'okay close the window', 'go to youtube', 'never mind, open the calculator']) expect(whileRunning(t), t).toBe('interrupt');
  });
  it('an addition to the task is queued: "and then ...", "also ...", "after that ..."', () => {
    for (const t of ['and then save it', 'And then open the calculator.', 'also open paint', 'after that close the window', 'then print the page', 'and open notepad', "when you're done, open the calendar", 'plus add a title']) expect(whileRunning(t), t).toBe('queue');
  });
  it('an instruction about the task under way is queued: it needs the conversation a stop would end', () => {
    for (const t of ['make it bigger', 'save that', 'no, make it red', 'actually make it bigger', 'do that again', 'print this too']) expect(whileRunning(t), t).toBe('queue');
  });
  it('words people also say to each other never interrupt: queued as before', () => {
    for (const t of ['can you pass me the remote', 'could you turn the page', 'look at the size of the thing', 'tell him I said hello', 'give me a second', 'let us go', 'call me tomorrow', 'please']) expect(whileRunning(t), t).toBe('queue');
  });
  it('a question is queued only when it is put to realtime: it says "you", or it adds to the task', () => {
    for (const t of ['are you done?', 'how long will you take?', "what's your progress", 'is that yours', "when do you think you'll finish", 'can you also save it', 'can you make it blue too', 'and then is it saved?', 'also what time is it']) expect(whileRunning(t), t).toBe('queue');
  });
  it('any other question is the room talking: ignored, not run after the work', () => {
    for (const t of ['Is she?', 'Does this even test for court results?', 'Is it done?', 'what time is it', 'is the door open', 'So, why did that happen?', 'no, where is it', 'do they know about this']) expect(whileRunning(t), t).toBe('ignore');
  });
  it('"do it", "do that again" is an instruction, not a question', () => {
    for (const t of ['do that again', 'do it again', 'do the same for this one']) expect(whileRunning(t), t).toBe('queue');
  });
  it('after a stop the sentence was said to realtime: a question in it counts', () => {
    expect(whileRunning('Wait, what time is it?', true)).toBe('queue');
    expect(whileRunning('Wait, the weather has been nice', true)).toBe('ignore');
  });
  it('a media command is not an interruption: it is pressed at once and the work goes on', () => {
    for (const t of ['pause', 'volume up', 'next song', 'stop the music']) expect(whileRunning(t), t).toBe('queue');
  });
  it('anything else is ignored: room talk, a lone filler, half a sentence', () => {
    for (const t of ['and then she told me it was fine', 'the market is slow today', 'yeah I know right', 'um', 'actually', 'and then', 'no problem', 'I think we should open the window', 'she said open the door', "let me think about it", 'can I go now']) expect(whileRunning(t), t).toBe('ignore');
  });
});

describe('leadOpen: a request that starts by opening an app', () => {
  const call = (t: string, anyRest = false) => { const l = leadOpen(t, anyRest); return l ? [l.cmd.call.args.action, l.cmd.call.args.name ?? l.cmd.call.args.processName ?? l.cmd.call.args.url, l.rest] : null; };
  it('open, switch to and go to a site, with what follows', () => {
    expect(call('open paint and draw a horse')).toEqual(['open_app', 'paint', 'draw a horse']);
    expect(call('Open Paint, and then draw a horse.')).toEqual(['open_app', 'paint', 'draw a horse.']);
    expect(call('Open Paint. Draw a horse.')).toEqual(['open_app', 'paint', 'Draw a horse.']);
    expect(call('Okay, can you open notepad then type hello world')).toEqual(['open_app', 'notepad', 'type hello world']);
    expect(call('switch to chrome and open a new tab')).toEqual(['focus', 'chrome', 'open a new tab']);
    expect(call('go to youtube and search for cats')).toEqual(['open_url', 'https://www.youtube.com', 'search for cats']);
    expect(call('open paint and')).toEqual(['open_app', 'paint', '']);
  });
  it('nothing else may run ahead of the sentence: close, type, tabs, scrolling, media', () => {
    for (const t of ['close notepad and open paint', 'type hello and open paint', 'new tab and go to youtube', 'scroll down and click the link', 'pause and open spotify', 'minimize chrome and open paint']) expect(leadOpen(t), t).toBeNull();
  });
  it('no second clause, a first clause that is not a command, or an app name cut short: null', () => {
    for (const t of ['open paint', 'Open Paint.', 'draw a horse and open paint', 'open the file and print it', 'open android studio', 'open pai']) expect(leadOpen(t), t).toBeNull();
  });
  it('what follows must be an instruction of its own, and not about sending, deleting or paying', () => {
    for (const t of ['open word and excel', 'open gmail and send the draft', 'open photos and delete the last one', 'open the store and buy it', 'open notepad and press enter']) expect(leadOpen(t), t).toBeNull();
  });
  it('anyRest: only the first clause is judged', () => {
    expect(call('open word and excel', true)).toEqual(['open_app', 'word', 'excel']);
    expect(call('open gmail and send the draft', true)).toEqual(['open_url', 'https://mail.google.com', 'send the draft']);
    expect(leadOpen('close notepad and open paint', true)).toBeNull();
  });
});

describe('a question put to realtime, right after its reply', () => {
  const long = "What do you mean you couldn't see the previous thing I told you about filling in the circle because there was already a circle on the screen.";
  it('is for realtime at any length in the follow-up window, and only there', () => {
    expect(long.split(' ').length).toBeGreaterThan(25);
    expect(isInstruction(long, { followUp: true })).toBe(true);
    expect(isInstruction(long, { followUp: false })).toBe(false);
    for (const t of ['Why did you delete the circle and draw it again when all I asked for was to fill the one that was already there in red, which is not the same thing at all?',
      "So what took you so long to do that when the only thing I asked for was one colour change on a shape that was already sitting there on the canvas?",
      "Can you hear me at all or is the microphone picking up everything else in this room apart from the words that I am actually saying to you right now?"]) {
      expect(t.split(' ').length, t).toBeGreaterThan(25);
      expect(isInstruction(t, { followUp: true }), t).toBe(true);
    }
  });
  it('room talk stays out: a long question that is not put to "you", a long remark, and the speaker about themselves', () => {
    for (const t of ['What is the name of that restaurant we went to last summer with the whole family when it rained all day and nobody wanted to walk back to the hotel afterwards?',
      'and then she told me that she was never coming back to the city because of what happened at the office last year, which you already know about anyway',
      'Yeah, I mean you know how it is when the whole storage is full and nobody has checked it for weeks and then everything stops working at the same time, right?',
      'Can I ask what you think about the whole thing before we go any further with it, because honestly it has been bothering me for most of this week already?']) {
      expect(t.split(' ').length, t).toBeGreaterThan(25);
      expect(isInstruction(t, { followUp: true }), t).toBe(false);
    }
  });
});

describe('a short reaction or reply in front of an instruction does not hide it', () => {
  // [heard, what is judged once the reaction is set aside]
  const led: [string, string][] = [
    ['Perfect. Now add another one just like it to its left.', 'Now add another one just like it to its left.'],   // heard hands-free, dropped as "not for me"
    ['Looks good. Close it and open up my email.', 'Close it and open up my email.'],                             // the same
    ['perfect now add another one just like it to its left', 'now add another one just like it to its left'],
    ['looks good close it and open up my email', 'close it and open up my email'],
    ['Perfect! Open Notepad.', 'Open Notepad.'],
    ['Nice, make it red.', 'make it red.'],
    ['Cool. Close the window.', 'Close the window.'],
    ['Awesome, save it.', 'save it.'],
    ['Good. Now make it bigger.', 'Now make it bigger.'],
    ["That's great. Send it to Dana.", 'Send it to Dana.'],
    ['That works, close it.', 'close it.'],
    ['Thanks. Close the window.', 'Close the window.'],
    ['Thank you! Open my email.', 'Open my email.'],
    ['Love it. Save it as a PNG.', 'Save it as a PNG.'],
    ['Beautiful, print it.', 'print it.'],
    ['Wow. Show me the next one.', 'Show me the next one.'],
    ['Oh that looks really good, save it.', 'save it.'],
    ['Yes. Open the downloads folder.', 'Open the downloads folder.'],
    ['Yeah, close it.', 'close it.'],
    ['No. Open Notepad instead.', 'Open Notepad instead.'],
    ['Okay. Perfect. Close it.', 'Close it.'],
    ['Thanks open my email', 'open my email'],
    ['Perfect, what time is it?', 'what time is it?'],
  ];
  it.each(led)('%s', (heard, rest) => {
    expect(afterReaction(heard, new Set(['now', 'close', 'open']))).toBe(rest);
    expect(isInstruction(rest, { followUp: false }), rest).toBe(true);
    expect(isInstruction(heard, { followUp: false }), 'cold').toBe(true);
    expect(isInstruction(heard, { followUp: true }), 'as a follow-up').toBe(true);
  });
  it('"great", already a filler, is unchanged', () => {
    expect(isInstruction('Great, fill it in and make it red.', { followUp: false })).toBe(true);
  });
  it.each(['Perfect.', 'Looks good!', 'Nice', "That's great.", 'Thanks a lot.', 'Love it!', 'Okay. Perfect.', 'Wow, thank you.'])('a reaction on its own is not a request: %s', t => {
    expect(afterReaction(t)).toBe(t);
    expect(isInstruction(t, { followUp: false })).toBe(false);
    expect(isInstruction(t, { followUp: true })).toBe(false);
    expect(whileRunning(t)).toBe('ignore');
    expect(matchInstant(t)).toBeNull();
    expect(matchMedia(t)).toBeNull();
  });
  it.each([
    "Looks good to me, I'll call him later.", "Nice, she said she'd come tomorrow.", 'Perfect, I was just about to say that.', "That's great news, honestly.",
    'Thanks, I really needed that today.', 'Yeah, the weather has been nice.', 'Good morning everyone.', 'Cool, cool, so anyway she left.', 'Perfect. Can I go now?',
    'Good call.', 'Nice try.', 'Nice play!', 'I love it when you call', 'no problem', 'Wow what a day', 'John, call me later',
  ])('room talk stays out: %s', t => {
    expect(isInstruction(t, { followUp: false })).toBe(false);
    expect(whileRunning(t)).toBe('ignore');
    expect(matchInstant(t)).toBeNull();
    expect(matchMedia(t)).toBeNull();
  });
  it('"no" without a comma or full stop is not set aside: it also starts a phrase', () => {
    for (const t of ['no call today', 'no show tonight', 'right turn ahead']) expect(isInstruction(t, { followUp: false }), t).toBe(false);
  });
  it('a reply that passed as a follow-up still does, whatever comes after it', () => {
    for (const t of ['No, leave it as it is', 'Yes, the blue one', 'no, the other one']) expect(isInstruction(t, { followUp: true }), t).toBe(true);
  });
  it('the instant and media commands are reached behind a reaction', () => {
    expect(JSON.stringify(matchInstant('Perfect. Open Notepad.')?.call)).toBe(JSON.stringify(matchInstant('open notepad')?.call));
    expect(JSON.stringify(matchInstant('Looks good, close the window')?.call)).toBe(JSON.stringify(matchInstant('close the window')?.call));
    expect(JSON.stringify(matchInstant('Okay. Nice. Now open Chrome.')?.call)).toBe(JSON.stringify(matchInstant('open chrome')?.call));
    expect(matchInstant('Thanks. Type Hello World')?.call.args.text).toBe('Hello World');
    expect(matchMedia('Nice. Pause.')?.call.args.combo).toBe('playpause');
    expect(matchInstant('Perfect. Open Notepad and send it')).toBeNull();   // the refusals hold
    expect(matchInstant('Perfect, delete the file')).toBeNull();
  });
  it('whileRunning judges what follows the reaction', () => {
    expect(whileRunning('Perfect. Open Notepad.')).toBe('interrupt');
    expect(whileRunning('Yes, open the downloads folder instead')).toBe('interrupt');
    expect(whileRunning('Perfect. Now add another one just like it to its left.')).toBe('queue');
    expect(whileRunning('Looks good. Close it and open up my email.')).toBe('queue');
    expect(whileRunning('Nice, and then save it')).toBe('queue');
    expect(whileRunning('Thanks. Can you pass me the remote')).toBe('queue');
    expect(whileRunning('Perfect. Is it done?')).toBe('ignore');
  });
  it('leadOpen: the app is still opened ahead of the rest', () => {
    const l = leadOpen('Perfect. Now open Paint and draw a horse');
    expect([l?.cmd.call.args.name, l?.rest]).toEqual(['paint', 'draw a horse']);
    expect(leadOpen('Looks good, open notepad then type hello world')?.rest).toBe('type hello world');
    expect(leadOpen('Perfect. Close notepad and open paint')).toBeNull();
  });
  it('startsMedia, the wake phrase and the stop words are seen behind it too', () => {
    expect(startsMedia('Nice. Play some jazz on youtube')).toBe(true);
    expect(matchWake('Perfect. Hey realtime, make it red')).toEqual({ woke: true, rest: 'make it red', called: true });
    expect(matchWake('Looks good. Real time.')).toEqual({ woke: true, rest: '', called: false });
    expect(matchWake('Okay, realtime open paint')).toEqual({ woke: true, rest: 'open paint', called: true });   // "okay" still calls
    for (const t of ['Perfect. Real time data is late', 'Nice, in real life', 'good real time', 'Perfect. Hey Ryan']) expect(matchWake(t).woke, t).toBe(false);
    expect(isStopWord(afterReaction('Perfect. Stop.'))).toBe(true);
    expect(isStopWord(afterReaction('Okay, hold on.'), true)).toBe(true);
    expect(isStopWord(afterReaction('Perfect. Stop the music'), true)).toBe(false);
  });
});
