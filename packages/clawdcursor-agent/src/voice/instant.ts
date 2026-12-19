/**
 * Instant commands: a few plain spoken commands run straight through clawdcursor's tools, with no model. A pure
 * function: `matchInstant(text)` returns the tool call to make, or null. Null is the answer to anything it is not
 * sure of, and the text then goes to the agent. A wrong instant action is worse than a slow correct one, so every rule
 * here refuses when in doubt. English only.
 */

export interface InstantCall { tool: string; args: Record<string, unknown> }
export interface InstantCommand {
  call: InstantCall;
  /** The line printed on success, e.g. "Opened Paint." */
  done: string;
  /** It starts audio playing (play, next, previous): realtime then goes dormant so the sound is not taken for speech. */
  startsAudio?: boolean;
}

/** Words that send the whole request to the agent: acting on the world, or pressing Enter or Delete. */
const NEVER = new Set([
  'send', 'delete', 'remove', 'erase', 'pay', 'buy', 'purchase', 'order', 'submit', 'confirm', 'post', 'publish',
  'transfer', 'format', 'install', 'uninstall', 'download', 'approve', 'accept', 'agree', 'checkout', 'subscribe',
  'enter', 'return', 'press', 'hit', 'click', 'password', 'login', 'sign', 'yes', 'ok', 'okay',
]);
/** Does the text hold one of those words? */
export function hasNever(text: string): boolean {
  return text.toLowerCase().split(/[^a-z']+/).some(x => NEVER.has(x));
}
/** A second clause or a second step. */
const JOINERS = new Set(['and', 'then', 'also', 'after', 'before', 'while', 'but', 'plus', 'so', 'because', 'if', 'when']);

const WORDS_IN_APP = 3;
/** Not an app name: a reference to something else, or a part of a sentence. */
const NOT_AN_APP = new Set([
  'it', 'this', 'that', 'them', 'these', 'those', 'here', 'there', 'a', 'an', 'my', 'me', 'new', 'next', 'previous',
  'last', 'first', 'tab', 'tabs', 'window', 'windows', 'file', 'folder', 'document', 'website', 'site', 'page', 'url',
  'link', 'recording', 'timer', 'over', 'again', 'up', 'down', 'back', 'forward', 'everything', 'all', 'something',
  'apps', 'programs', 'another', 'other', 'one', 'both', 'tag', 'tags', 'in', 'on', 'off', 'to', 'for', 'with', 'from', 'of',
]);

/** Spoken name to process name, for the window actions (the title of a window rarely holds the app's name). */
const PROCESS: Record<string, string> = {
  chrome: 'chrome', 'google chrome': 'chrome', edge: 'msedge', 'microsoft edge': 'msedge', firefox: 'firefox',
  notepad: 'notepad', paint: 'mspaint', word: 'winword', excel: 'excel', powerpoint: 'powerpnt', outlook: 'outlook',
};

const SITES: Record<string, string> = {
  youtube: 'https://www.youtube.com', google: 'https://www.google.com', gmail: 'https://mail.google.com',
  github: 'https://github.com', reddit: 'https://www.reddit.com', facebook: 'https://www.facebook.com',
  amazon: 'https://www.amazon.com', netflix: 'https://www.netflix.com', wikipedia: 'https://www.wikipedia.org',
  linkedin: 'https://www.linkedin.com', instagram: 'https://www.instagram.com', twitch: 'https://www.twitch.tv',
  spotify: 'https://open.spotify.com', chatgpt: 'https://chatgpt.com',
};
/** Names that are also an installed app: "open spotify" opens the app, not the site. */
const ALSO_AN_APP = new Set(['spotify', 'chatgpt']);
const DOMAIN = /^(?:[a-z0-9-]+\.)+(?:com|org|net|io|dev|co|app|ai|edu|gov|uk|de|fr|tv|me|info)$/;

const MAX_TYPED = 160;

const cap = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1);

/** Lowercase words with the punctuation a transcriber adds taken off; null when the text has a second clause. */
function words(text: string): string[] | null {
  if (/[,;:\n]/.test(text)) return null;
  const w = text.toLowerCase().replace(/[.!?]+(?=\s|$)/g, ' ').replace(/["'`()]/g, '').split(/\s+/).filter(Boolean);
  return w.length ? w : null;
}

/** Words that say the last thing went well. */
const GOOD = '(?:good|great|perfect|nice|cool|awesome|beautiful|excellent|amazing|lovely|wonderful|brilliant|fantastic|fine|neat|sweet)';
/** A reaction: it says how the last thing went, or gives thanks for it, and asks for nothing ("perfect", "looks good", "that's great", "love it", "thank you"). */
const REACTION = new RegExp(`^(?:(?:oh|ah) )?(?:(?:(?:(?:that|it|this) (?:is|was|looks|sounds|works)|that's|it's|looks|sounds|works) )?(?:(?:really|very|so|pretty|all) )?${GOOD}(?: (?:job|work|one))?|(?:that|it|this) works|(?:i )?(?:love|like) (?:it|that|this)|thanks(?: a lot| so much)?|thank you(?: (?:so|very) much)?|wow|well done)$`);
/** A reply in front of a request ("yes, ...", "no. ..."). Set aside only with a comma or full stop after it: "no" and "right" also start a phrase ("no problem", "right click"). */
const REPLY = /^(?:yes|yeah|yep|yup|no|nope|okay|ok|sure|right|alright|all right)$/;
const MAX_REACTION_WORDS = 5;

/**
 * What was said without the short reactions and replies in front of it ("Perfect. Now add another one." gives "Now add
 * another one."): people answer what they see before they ask for the next thing, and the reaction must not hide the request.
 * Judged clause by clause: a reaction or reply that ends on a comma or full stop is set aside. A reaction with no punctuation
 * after it ("looks good close it") is set aside only when two words or more follow ("nice try" and "good call" are remarks),
 * and, when `starts` is given, only when the first of them is in it. The text comes back unchanged when it does not start
 * with one, and when nothing follows: a reaction by itself is not a request, and is judged as it always was.
 */
export function afterReaction(text: string, starts?: Set<string>): string {
  const raw = [...text.matchAll(/\S+/g)];
  const toks = raw.map(m => ({ w: m[0].toLowerCase().replace(/’/g, "'").replace(/[^\p{L}\p{N}']/gu, ''), stop: /[,.!?;:…]$/.test(m[0]) }));
  let i = 0;
  for (;;) {
    let n = Math.min(MAX_REACTION_WORDS, toks.length - i);
    for (; n > 0; n--) {
      const part = toks.slice(i, i + n);
      if (part.slice(0, -1).some(t => t.stop)) continue;
      const s = part.map(t => t.w).join(' ');
      if (part[n - 1].stop ? REACTION.test(s) || REPLY.test(s) : REACTION.test(s) && toks.length - i - n >= 2 && (!starts || starts.has(toks[i + n].w))) break;
    }
    if (!n) break;
    i += n;
  }
  return i > 0 && i < raw.length ? text.slice(raw[i].index) : text;
}

/** The request without "please", "can you" and the like at its two ends, in the speaker's own case. */
function core(text: string): string {
  let t = text.trim().replace(/[.!?\s]+$/, '');
  // "uh" and "um" anywhere ("open uh chrome") are noise, not words.
  t = t.replace(/(^|\s)(?:u+h+m*|u+m+|erm+|e+r+m+)\b[,.]?(?=\s|$)/gi, ' ').replace(/\s+/g, ' ').trim();
  for (;;) {
    const before = t;
    // Fillers and the wake phrase at the front ("Okay, um pause", "Great play", "Hey realtime, open paint").
    t = t.replace(/^(?:(?:hey|hi|okay|ok)[\s,.]+real[\s-]?time|(?:in\s+)?real[\s-]?time(?=\s*[,.])|okay|ok|so|alright|all right|great|now|well|hey|hi)\b[\s,.!?-]*/i, '');
    t = t.replace(/^(?:hey\s+)?(?:please|kindly|(?:can|could|would|will)\s+you(?:\s+please)?|i\s+(?:want|need|would\s+like)\s+you\s+to)\s*,?\s+/i, '');
    t = t.replace(/\s*,?\s+(?:please|for me|thanks|thank you)$/i, '');
    t = afterReaction(t);   // "Perfect. Open Notepad."
    if (t === before) break;
  }
  return t.trim();
}

function appName(raw: string): string | null {
  const w = words(raw.replace(/\s+(?:app|application)$/i, ''));
  if (!w || w.length > WORDS_IN_APP) return null;
  if (w.join(' ') !== 'file explorer' && w.some(x => NOT_AN_APP.has(x))) return null;
  if (!w.every(x => /^[a-z0-9][a-z0-9+#.\-]*$/.test(x))) return null;
  if (w.some(x => x.includes('.'))) return null;        // a site or a file, not an app
  return w.join(' ');
}

/**
 * The app's windows, by process: never by title, where "close slack" would close a browser window whose page title
 * merely holds the word. An app not in the table goes by its name as the process; when no process has it the call
 * fails and the request goes to the agent.
 */
function windowArgs(action: string, app: string): Record<string, unknown> {
  return { action, processName: PROCESS[app] ?? app };
}

function site(raw: string): string | null {
  const t = raw.toLowerCase().replace(/\s+dot\s+/g, '.').replace(/^the\s+/, '').replace(/\s+(?:website|site|page)$/, '').trim();
  if (SITES[t]) return SITES[t];
  if (DOMAIN.test(t)) return `https://${t}`;
  return null;
}

/** The command in a spoken request, or null when it is anything else. */
export function matchInstant(text: string): InstantCommand | null {
  const c = core(text);
  const w = words(c);
  if (!w) return null;
  if (w.some(x => NEVER.has(x) || JOINERS.has(x))) return null;
  const s = w.join(' ');
  const rest = (re: RegExp): string | null => { const m = re.exec(s); return m ? m[1] : null; };

  const key = (combo: string, done: string): InstantCommand => ({ call: { tool: 'computer', args: { action: 'key', combo } }, done });

  // Whole-phrase commands first, so that "new tab" is never an app called "new tab".
  if (/^(?:open (?:up )?)?(?:a )?new tab$/.test(s)) return key('mod+t', 'Opened a new tab.');
  if (/^close (?:the |this |current |that )?(?:current )?tab$/.test(s)) return key('mod+w', 'Closed the tab.');
  if (/^(?:go|navigate|move) back$/.test(s)) return key('alt+Left', 'Went back.');
  if (/^(?:go|navigate|move) forward$/.test(s)) return key('alt+Right', 'Went forward.');
  const dir = rest(/^scroll (up|down)$/);
  if (dir) return { call: { tool: 'computer', args: { action: 'scroll', direction: dir } }, done: `Scrolled ${dir}.` };

  const typed = /^type (?:out )?(.+)$/i.exec(c);
  if (typed) {
    const t = typed[1].trim();
    const first = t.toLowerCase().split(/\s+/)[0];
    if (!t || t.length > MAX_TYPED || ['in', 'into', 'out', 'up', 'something', 'anything', 'it', 'this', 'that', 'here', 'there', 'a', 'an', 'my', 'your', 'the', 'what', 'whatever'].includes(first)) return null;
    // A place at the end ("... in TextEdit", "... into the search box", "... on Notepad") is where to type, not what:
    // the agent finds it. Dictation that only sounds like one ("I'm on it") goes to the agent too.
    if (/\s(?:in|into|inside|on|onto)\s+\S+(?:\s+\S+){0,3}$/i.test(t)) return null;
    return { call: { tool: 'computer', args: { action: 'type', text: t } }, done: 'Typed it.' };
  }

  const goto = rest(/^go to (.+)$/);
  if (goto) {
    const url = site(goto);
    if (url) return { call: { tool: 'window', args: { action: 'open_url', url } }, done: `Opened ${url.replace(/^https:\/\/(?:www\.)?/, '')}.` };
    // "go to paint" could be an app or a page: the agent decides.
    return null;
  }

  const open = rest(/^(?:open|launch|start)(?: up)?(?: the)?(?: app| application)? (.+)$/);
  if (open) {
    const app = appName(open);
    if (!app) return null;
    if (SITES[app] && !PROCESS[app] && !ALSO_AN_APP.has(app)) return { call: { tool: 'window', args: { action: 'open_url', url: SITES[app] } }, done: `Opened ${SITES[app].replace(/^https:\/\/(?:www\.)?/, '')}.` };
    const shown = cap(app);
    return { call: { tool: 'window', args: { action: 'open_app', name: app } }, done: `Opened ${shown}.` };
  }

  const focus = rest(/^(?:switch to|focus|bring up) (.+)$/);
  if (focus) {
    const app = appName(focus);
    if (!app) return null;
    return { call: { tool: 'window', args: windowArgs('focus', app) }, done: `Switched to ${cap(app)}.` };
  }

  const close = rest(/^close (.+)$/);
  if (close) {
    if (/^(?:this |the |current )?window$/.test(close)) return { call: { tool: 'window', args: { action: 'close' } }, done: 'Closed the window.' };
    const app = appName(close);
    if (!app) return null;
    return { call: { tool: 'window', args: windowArgs('close', app) }, done: `Closed ${cap(app)}.` };
  }

  const sized = /^(minimi[sz]e|maximi[sz]e)(?: (.+))?$/.exec(s);
  if (sized) {
    const action = sized[1].startsWith('min') ? 'minimize' : 'maximize';
    const past = action === 'minimize' ? 'Minimized' : 'Maximized';
    const target = sized[2];
    if (!target || /^(?:this|the|current|this window|the window|window|the current window|current window)$/.test(target)) {
      return { call: { tool: 'window', args: { action } }, done: `${past} the window.` };
    }
    const app = appName(target);
    if (!app) return null;
    return { call: { tool: 'window', args: windowArgs(action, app) }, done: `${past} ${cap(app)}.` };
  }

  return null;
}

/** One Windows volume press is 2%; "volume up" is five of them. */
const VOLUME_STEPS = 5;
const MAX_VOLUME_PRESSES = 50;

/**
 * Media commands: the media keys, pressed at once, even while the agent is working (session.ts runs them before the queue).
 * Same refusals as matchInstant (second clauses, never-words), and only these exact phrasings; "pause the download",
 * "play a song by X" and "skip two minutes" are not here and go to the agent.
 */
export function matchMedia(text: string): InstantCommand | null {
  const w = words(core(text));
  if (!w || w.some(x => NEVER.has(x) || JOINERS.has(x))) return null;
  const s = w.join(' ');
  const press = (combo: string, done: string, startsAudio = false): InstantCommand => ({ call: { tool: 'computer', args: { action: 'key', combo } }, done, ...(startsAudio ? { startsAudio } : {}) });
  const THING = '(?:the )?(?:music|song|track|video|media|playback|audio)';

  if (/^pause$/.test(s) || new RegExp(`^(?:pause|stop) ${THING}$`).test(s)) return press('playpause', 'Paused.');
  if (/^(?:play pause|play\/pause|play or pause|toggle playback)$/.test(s)) return press('playpause', 'Toggled play and pause.', true);
  if (/^(?:play|resume|continue)$/.test(s) || /^(?:resume|continue) playing$/.test(s) || new RegExp(`^(?:resume|continue) ${THING}$`).test(s) || /^play the (?:music|song|track|video|media|playback|audio)$/.test(s)) {
    return press('playpause', s.startsWith('play') ? 'Played.' : 'Resumed.', true);
  }
  if (/^skip(?: (?:this|the))?(?: (?:song|track))?$/.test(s) || /^(?:(?:go|skip) to |play )?(?:the )?next (?:song|track)$/.test(s)) return press('nexttrack', 'Next track.', true);
  if (/^(?:(?:go|skip) (?:back )?to |play )?(?:the )?(?:previous|last) (?:song|track)$/.test(s) || /^go back (?:a|one) (?:song|track)$/.test(s)) return press('prevtrack', 'Previous track.', true);
  if (/^(?:mute|unmute)(?: (?:the|my))?(?: (?:sound|volume|audio|computer|pc|speakers))?$/.test(s)) return press('mute', s.startsWith('un') ? 'Unmute (toggled).' : 'Mute (toggled).');

  const vol = /^(?:turn |put |bring )?(?:the )?volume (up|down)(?: by (\d{1,3}))?$/.exec(s) ?? /^(?:turn|bring) (up|down) the volume(?: by (\d{1,3}))?$/.exec(s) ??
    /^(raise|lower|increase|decrease|turn up|turn down) the volume(?: by (\d{1,3}))?$/.exec(s) ?? /^(louder|quieter)$/.exec(s);
  if (vol) {
    const up = ['up', 'raise', 'increase', 'turn up', 'louder'].includes(vol[1]);
    const by = vol[2] ? Math.max(1, Math.min(MAX_VOLUME_PRESSES, Math.round(Number(vol[2]) / 2))) : VOLUME_STEPS;
    const key = up ? 'volumeup' : 'volumedown';
    return press(Array(by).fill(key).join(' '), `Volume ${up ? 'up' : 'down'}${vol[2] ? ` by ${vol[2]}` : ''}.`);
  }
  return null;
}
