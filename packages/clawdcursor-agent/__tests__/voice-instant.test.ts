import { describe, it, expect } from 'vitest';
import { matchInstant, matchMedia } from '../src/voice/instant';
import { runInstant, type ToolCaller } from '../src/voice/instant-runner';

const call = (t: string) => matchInstant(t)?.call;

describe('matchInstant: commands', () => {
  const table: [string, string, Record<string, unknown>][] = [
    ['Open Paint.', 'window', { action: 'open_app', name: 'paint' }],
    ['open paint', 'window', { action: 'open_app', name: 'paint' }],
    ['Open up Notepad', 'window', { action: 'open_app', name: 'notepad' }],
    ['launch calculator', 'window', { action: 'open_app', name: 'calculator' }],
    ['start chrome', 'window', { action: 'open_app', name: 'chrome' }],
    ['Please open Visual Studio Code.', 'window', { action: 'open_app', name: 'visual studio code' }],
    ['can you open spotify', 'window', { action: 'open_app', name: 'spotify' }],
    ['Could you please open outlook?', 'window', { action: 'open_app', name: 'outlook' }],
    ['open the calculator app', 'window', { action: 'open_app', name: 'calculator' }],
    ['open file explorer please', 'window', { action: 'open_app', name: 'file explorer' }],
    ['OPEN NOTEPAD!', 'window', { action: 'open_app', name: 'notepad' }],
    ['switch to chrome', 'window', { action: 'focus', processName: 'chrome' }],
    ['Switch to Slack.', 'window', { action: 'focus', processName: 'slack' }],
    ['focus paint', 'window', { action: 'focus', processName: 'mspaint' }],
    ['close notepad', 'window', { action: 'close', processName: 'notepad' }],
    ['close slack please', 'window', { action: 'close', processName: 'slack' }],
    ['close this window', 'window', { action: 'close' }],
    ['close the window', 'window', { action: 'close' }],
    ['minimize chrome', 'window', { action: 'minimize', processName: 'chrome' }],
    ['minimise this', 'window', { action: 'minimize' }],
    ['minimize', 'window', { action: 'minimize' }],
    ['maximize this window', 'window', { action: 'maximize' }],
    ['Maximize Excel.', 'window', { action: 'maximize', processName: 'excel' }],
    ['scroll down', 'computer', { action: 'scroll', direction: 'down' }],
    ['Scroll up.', 'computer', { action: 'scroll', direction: 'up' }],
    ['please scroll down', 'computer', { action: 'scroll', direction: 'down' }],
    ['go back', 'computer', { action: 'key', combo: 'alt+Left' }],
    ['Go back.', 'computer', { action: 'key', combo: 'alt+Left' }],
    ['go forward', 'computer', { action: 'key', combo: 'alt+Right' }],
    ['new tab', 'computer', { action: 'key', combo: 'mod+t' }],
    ['open a new tab', 'computer', { action: 'key', combo: 'mod+t' }],
    ['open up a new tab', 'computer', { action: 'key', combo: 'mod+t' }],
    ['close tab', 'computer', { action: 'key', combo: 'mod+w' }],
    ['close this tab', 'computer', { action: 'key', combo: 'mod+w' }],
    ['close the current tab', 'computer', { action: 'key', combo: 'mod+w' }],
    ['type hello world', 'computer', { action: 'type', text: 'hello world' }],
    ['Type Hello World.', 'computer', { action: 'type', text: 'Hello World' }],
    ['please type see you at noon', 'computer', { action: 'type', text: 'see you at noon' }],
    ['open youtube', 'window', { action: 'open_url', url: 'https://www.youtube.com' }],
    ['Please open GitHub.', 'window', { action: 'open_url', url: 'https://github.com' }],
    ['launch reddit', 'window', { action: 'open_url', url: 'https://www.reddit.com' }],
    ['go to youtube', 'window', { action: 'open_url', url: 'https://www.youtube.com' }],
    ['Go to YouTube.', 'window', { action: 'open_url', url: 'https://www.youtube.com' }],
    ['go to github', 'window', { action: 'open_url', url: 'https://github.com' }],
    ['go to example.com', 'window', { action: 'open_url', url: 'https://example.com' }],
    ['go to example dot com', 'window', { action: 'open_url', url: 'https://example.com' }],
    ['go to wikipedia.org', 'window', { action: 'open_url', url: 'https://wikipedia.org' }],
    ['can you go to the reddit website', 'window', { action: 'open_url', url: 'https://www.reddit.com' }],
  ];
  it.each(table)('%s', (text, tool, args) => {
    const c = call(text);
    expect(c).toBeDefined();
    expect(c!.tool).toBe(tool);
    expect(c!.args).toEqual(args);
  });

  it('says what it did', () => {
    expect(matchInstant('open paint')!.done).toBe('Opened Paint.');
    expect(matchInstant('close notepad')!.done).toBe('Closed Notepad.');
    expect(matchInstant('go back')!.done).toBe('Went back.');
  });
});

describe('matchInstant: never instant', () => {
  const agent = [
    // a second clause
    'open Paint and draw a clock', 'open paint, then draw a clock', 'open notepad and type hello',
    'close notepad and open paint', 'open paint then close it', 'go back and scroll down', 'type hello; open paint',
    'open paint after you close chrome', 'scroll down while I read', 'open paint then',
    // send, delete, pay, buy, submit, confirm wording
    'send the email', 'open outlook and send it', 'delete this file', 'delete everything', 'type send', 'pay the invoice',
    'buy it', 'buy milk', 'submit the form', 'confirm the order', 'close notepad and delete it', 'remove the file',
    'purchase it', 'post it', 'publish the page', 'install chrome', 'uninstall paint', 'download the report',
    'open the delete dialog', 'format the disk', 'subscribe', 'sign in', 'accept the terms', 'approve it', 'transfer the money',
    // Enter and Delete
    'press enter', 'press delete', 'hit enter', 'type hello and press enter', 'type hello enter', 'press return', 'press the delete key',
    'click ok', 'yes', 'ok',
    // not sure
    'open it', 'open this', 'open that file', 'open my documents', 'open a file', 'open the folder', 'open example.com',
    'open a document', 'start a timer', 'start recording', 'start over', 'close it', 'close that', 'close everything',
    'close all windows', 'close the other window', 'switch to the next window', 'switch to tab two', 'switch to it',
    'focus on writing', 'go to the next page', 'go to paint', 'go to sleep', 'go to', 'go to the store', 'go to example.com/path',
    'go home', 'go', 'go up', 'back', 'forward', 'scroll', 'scroll left', 'scroll down to the bottom and stop', 'scroll to the top',
    'type', 'type in the search box', 'type something', 'type it', 'type a message to Bob', 'type the whole thing again',
    // where to type, not what: the agent finds the place (macOS run, 2026-12-17: typed "...in TextEdit" literally)
    'type hello from realtime in TextEdit', 'type hello world into the search box', 'type hello on notepad',
    'type my notes inside the document', 'please type hello in the chrome address bar',
    // the same for every other rule: a place or time after the command is never dropped
    'open notepad on my second screen', 'switch to chrome in the background', 'close paint in 5 minutes',
    'scroll down in chrome', 'go to youtube in edge', 'minimize chrome on the left', 'open paint in a new window',
    'write a poem', 'write hello', 'draw a clock', 'hello', 'what time is it', 'now draw a clock in it', 'now close it',
    'make it bigger', 'undo that', 'minimize it', 'maximize everything', 'open', 'open please', 'launch', 'new', 'tab',
    'open the new tab', 'open new window', 'open two apps', 'open one two three four', 'maybe open paint if you can',
    'open paint if it is not open', 'stop', 'cancel', '', '   ', '...',
  ];
  it.each(agent)('goes to the agent: %j', text => {
    expect(matchInstant(text)).toBeNull();
  });

  it('a long dictation to type is not instant', () => {
    expect(matchInstant('type ' + 'word '.repeat(60))).toBeNull();
  });
});

describe('runInstant', () => {
  const cmd = matchInstant('open paint')!;
  it('success: the done line, through the call the matcher made', async () => {
    const seen: unknown[] = [];
    const caller: ToolCaller = { async call(tool, args) { seen.push([tool, args]); return { ok: true, text: 'whatever the server said' }; } };
    expect(await runInstant(cmd, caller)).toEqual({ ok: true, text: 'Opened Paint.' });
    expect(seen).toEqual([['window', { action: 'open_app', name: 'paint' }]]);
  });
  it('a refusal is a result with its text', async () => {
    const caller: ToolCaller = { async call() { return { ok: false, text: 'Refused: the user is typing.\n' }; } };
    expect(await runInstant(cmd, caller)).toEqual({ ok: false, text: 'Refused: the user is typing.' });
  });
  it('an empty refusal still says something', async () => {
    const caller: ToolCaller = { async call() { return { ok: false, text: '  ' }; } };
    expect((await runInstant(cmd, caller)).text).toMatch(/refused/);
  });
  it('a throwing server is a failure, not a throw', async () => {
    const caller: ToolCaller = { async call() { throw new Error('connection closed'); } };
    expect(await runInstant(cmd, caller)).toEqual({ ok: false, text: 'connection closed' });
  });
});

describe('matchMedia: media commands', () => {
  const key = (t: string) => { const m = matchMedia(t); return m ? (m.call.args as { combo: string }).combo : null; };
  it.each([
    ['pause', 'playpause'], ['Pause.', 'playpause'], ['pause the music', 'playpause'], ['pause the video', 'playpause'], ['stop the music', 'playpause'],
    ['play', 'playpause'], ['resume', 'playpause'], ['continue', 'playpause'], ['resume playing', 'playpause'], ['play the music', 'playpause'], ['resume the song', 'playpause'],
    ['play pause', 'playpause'], ['play/pause', 'playpause'], ['please pause', 'playpause'],
    ['next song', 'nexttrack'], ['next track', 'nexttrack'], ['skip', 'nexttrack'], ['skip this song', 'nexttrack'], ['skip the track', 'nexttrack'], ['play the next song', 'nexttrack'], ['go to the next track', 'nexttrack'],
    ['previous song', 'prevtrack'], ['previous track', 'prevtrack'], ['last song', 'prevtrack'], ['play the previous track', 'prevtrack'], ['go back a song', 'prevtrack'],
    ['mute', 'mute'], ['unmute', 'mute'], ['mute the sound', 'mute'], ['unmute the volume', 'mute'],
    ['volume up', 'volumeup volumeup volumeup volumeup volumeup'], ['turn the volume down', 'volumedown volumedown volumedown volumedown volumedown'],
    ['turn up the volume', 'volumeup volumeup volumeup volumeup volumeup'], ['lower the volume', 'volumedown volumedown volumedown volumedown volumedown'], ['louder', 'volumeup volumeup volumeup volumeup volumeup'],
    ['volume up by 10', 'volumeup volumeup volumeup volumeup volumeup'], ['volume down by 4', 'volumedown volumedown'], ['volume up by 1', 'volumeup'],
  ])('%s -> %s', (text, combo) => { expect(key(text)).toBe(combo); });
  it('volume by a large number is capped', () => {
    expect(key('volume up by 999')!.split(' ')).toHaveLength(50);
  });
  it.each([
    'pause the download', 'play a song by Adele', 'play some jazz', 'play music', 'skip two minutes', 'skip ahead', 'next', 'next week', 'previous',
    'pause the music and open paint', 'pause, then play', 'volume', 'mute it and send the message', 'play the video on youtube', 'resume the download', 'unmute the call and talk',
    'turn up the heat', 'send next song', 'next song please and open spotify',
  ])('%s goes to the agent', text => { expect(matchMedia(text)).toBeNull(); });
  it('presses keys only: one computer key call, said in one short line', () => {
    expect(matchMedia('mute')).toEqual({ call: { tool: 'computer', args: { action: 'key', combo: 'mute' } }, done: 'Mute (toggled).' });
    expect(matchMedia('skip')?.done).toBe('Next track.');
  });
});
