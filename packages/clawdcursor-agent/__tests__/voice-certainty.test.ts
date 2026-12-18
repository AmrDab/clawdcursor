import { describe, it, expect } from 'vitest';
import { Certainty, SCORE, SURE, scoreStep } from '../src/voice/certainty';

const act = (tool: string, args: Record<string, unknown>, text: string, isError = false) => scoreStep({ tool, args }, text, isError);

describe('scoreStep: the table', () => {
  it('an error, a refusal or a failure is 0', () => {
    expect(act('accessibility', { action: 'invoke' }, 'boom', true)).toEqual({ score: 0, why: 'failed' });
    expect(act('accessibility', { action: 'invoke' }, 'Invoked "OK"\n[failed · NOT_FOUND · hint: x]')).toMatchObject({ score: 0 });
    expect(act('computer', { action: 'click' }, 'FENCED\n[refused · FENCED]')).toMatchObject({ score: 0 });
  });
  it('by name with a read-back is 95, without is 70', () => {
    expect(act('accessibility', { action: 'invoke' }, 'Invoked (read back ✓) "Save"')).toEqual({ score: SCORE.readBack, why: 'read back' });
    expect(act('accessibility', { action: 'set_value' }, 'Set (read back ✓) "Name"')).toMatchObject({ score: 95 });
    expect(act('accessibility', { action: 'set_value' }, 'Set "Name" — NOT verified. Read it to check.')).toMatchObject({ score: 70 });
    expect(act('accessibility', { action: 'smart_click' }, 'Clicked "Save"')).toMatchObject({ score: 70 });
    expect(act('accessibility', { action: 'invoke' }, 'Invoked (read back ✓) "x" NOT verified')).toMatchObject({ score: 70 });
  });
  it('open_app and focus are 90 when the window is confirmed, else 70', () => {
    expect(act('window', { action: 'open_app' }, 'Opened "paint" (pid=12, window="Untitled - Paint")')).toEqual({ score: 90, why: 'window confirmed' });
    expect(act('window', { action: 'focus' }, 'Focused matching window.')).toMatchObject({ score: 90 });
    expect(act('window', { action: 'open_app' }, 'Started "outlook" (pid=3) but no window yet')).toMatchObject({ score: 70 });
  });
  it('keys and typing are 90 with a read-back, else 70', () => {
    expect(act('computer', { action: 'type' }, 'Typed 5 chars (keys, read back ✓)')).toMatchObject({ score: 90 });
    expect(act('computer', { action: 'type' }, 'Typed 5 chars')).toMatchObject({ score: 70 });
    expect(act('computer', { action: 'key', combo: 'alt+Left' }, 'Pressed alt+Left')).toMatchObject({ score: 70 });
  });
  it('pixel actions, and anything on an opaque area, are 40', () => {
    for (const a of ['click', 'double_click', 'right_click', 'drag', 'drag_path', 'mouse_down', 'mouse_up']) {
      expect(act('computer', { action: a }, 'done')).toEqual({ score: 40, why: 'pixel drawing, not checked' });
    }
    expect(act('mouse_click', {}, 'Clicked')).toMatchObject({ score: 40 });
    // The browser tool clicks by visible text or selector: by name, so the agent is not sent to check a drawing.
    expect(act('browser', { action: 'click', text: 'Next' }, 'cdp_click: clicked "Next" (text): hit <button> "Next"')).toEqual({ score: 70, why: 'by name, not verified' });
    expect(act('accessibility', { action: 'invoke' }, 'Invoked (read back ✓) in an Opaque area')).toMatchObject({ score: 40 });
  });
  it('a scroll is 70', () => { expect(act('computer', { action: 'scroll' }, 'Scrolled down')).toMatchObject({ score: 70 }); });
  it('looks are not acts', () => {
    for (const [t, a] of [['accessibility', 'read_tree'], ['system', 'copy_all_text'], ['computer', 'screenshot'], ['computer', 'screenshot_region'], ['system', 'ocr']]) {
      expect(act(t, { action: a }, 'text')).toBe('look');
    }
    expect(act('desktop_screenshot', {}, 'img')).toBe('look');
  });
  it('a read by name that finds something is a look; one that comes back empty is neither', () => {
    const hit = '<untrusted-screen-content>\n[Button] "Pause" (12,34)\n</untrusted-screen-content>';
    for (const a of ['find', 'get_value']) expect(act('accessibility', { action: a }, hit)).toBe('look');
    expect(act('accessibility', { action: 'find' }, '(no elements found)\nsearched:\n...')).toBe('neutral');
    expect(act('accessibility', { action: 'find' }, 'Not found in the readable part of the window. — it may be in the part that did not answer')).toBe('neutral');
    expect(act('accessibility', { action: 'find' }, 'boom', true)).toMatchObject({ score: 0 });
  });
  it('waiting and finding are neither', () => {
    expect(act('computer', { action: 'wait' }, 'ok')).toBe('neutral');
    expect(act('window', { action: 'list' }, 'ok')).toBe('neutral');
  });
  it('the numbers are in one place and 80 is the bar', () => {
    expect(SURE).toBe(80);
    expect(SCORE.unverified).toBeLessThan(SURE);
    expect(SCORE.pixel).toBeLessThan(SURE);
    expect(SCORE.windowFront).toBeGreaterThanOrEqual(SURE);
  });
});

describe('open_app, with the text exactly as core builds it', () => {
  // quoteScreenText(s) is `"${s}"` with quotes and newlines in s turned into ' (core/untrusted-screen-content.ts); every
  // success with no read-back gets the result line [unverified] appended (surface/mcp-server.ts, result-codes.ts).
  const quote = (t: string) => `"${t.replace(/["\r\n]+/g, "'")}"`;
  const opened = (name: string, title: string, via = '') => `Opened "${name}" (pid=4242, window=${quote(title)})${via}`;
  const withLine = (t: string) => `${t}\n[unverified]`;
  const open = (text: string, isError = false) => scoreStep({ tool: 'window', args: { action: 'open_app', name: 'notepad' } }, text, isError);

  it('the real success, with the [unverified] line core appends, is 90 window confirmed', () => {
    expect(open(withLine(opened('notepad', 'Untitled - Notepad')))).toEqual({ score: 90, why: 'window confirmed' });
  });
  it('without the line, with a guide hint after it, and through the Start menu: still 90', () => {
    expect(open(opened('Paint', 'Untitled - Paint'))).toMatchObject({ score: 90 });
    expect(open(withLine(opened('Paint', 'Untitled - Paint') + '\nGuide: use name-based actions'))).toMatchObject({ score: 90 });
    expect(open(withLine(opened('mspaint', 'Untitled - Paint', ' (opened through the Start menu after the first route showed no window in 4 s)')))).toMatchObject({ score: 90 });
  });
  it('a title with quotes or a newline is quoted the way core does', () => {
    expect(open(withLine(opened('word', 'Say "hi"\nthere - Word')))).toMatchObject({ score: 90 });
  });
  it('a started process with no window yet stays at 70', () => {
    const t = 'Started "outlook" (outlook.exe, pid=77) but its window isn\'t up yet — some apps take a minute. Do not launch it again; wait, then window {"action":"focus","processName":"outlook"}.';
    expect(open(withLine(t))).toEqual({ score: 70, why: 'window not confirmed' });
    const h = 'Outlook was handed off to the running outlook.exe, pid=77, which has no window up yet — some apps take a minute. Do not launch it again; wait, then window {"action":"focus","processName":"outlook"}.';
    expect(open(withLine(h))).toMatchObject({ score: 70 });
  });
  it('not confirmed (core marks it an error) is 0', () => {
    const t = 'Could not confirm "x" opened — no window appeared and no process of it was found. If it is slow to start, wait, then window {"action":"focus","processName":"x"}; do not act on it before that succeeds.';
    expect(open(t, true)).toEqual({ score: 0, why: 'failed' });
  });
  it('a window title that says [unverified] does not lower it', () => {
    expect(open(withLine(opened('x', 'notes [unverified]')))).toMatchObject({ score: 90 });
  });
  it('through the Certainty tracker an open_app is 90, not "not checked"', () => {
    const x = new Certainty();
    expect(x.record({ tool: 'window', args: { action: 'open_app', name: 'notepad' } }, withLine(opened('notepad', 'Untitled - Notepad')), false)).toBe('certainty: 90% (window confirmed)');
    expect(x.describe()).toBe('certainty 90%');
  });
});

describe('Certainty: runs of unchecked steps', () => {
  const c = () => new Certainty();
  const click = (x: Certainty) => x.record({ tool: 'computer', args: { action: 'click' } }, 'Clicked', false);
  const named = (x: Certainty) => x.record({ tool: 'accessibility', args: { action: 'invoke' } }, 'Invoked (read back ✓) "OK"', false);
  const look = (x: Certainty) => x.record({ tool: 'computer', args: { action: 'screenshot_region' } }, 'img', false);

  it('nothing done is null', () => { expect(c().value()).toBeNull(); });
  it('the lowest unchecked step is the task certainty', () => {
    const x = c(); named(x); click(x); named(x);
    expect(x.value()).toBe(40);
  });
  it('a look after the acts counts as checking them', () => {
    const x = c(); click(x); click(x); look(x);
    expect(x.value()).toBe(100);
  });
  it('an act after a look starts a new run', () => {
    const x = c(); click(x); look(x); named(x);
    expect(x.value()).toBe(95);
    click(x);
    expect(x.value()).toBe(40);
  });
  it('a look with nothing before it is still null (nothing was done)', () => {
    const x = c(); look(x);
    expect(x.value()).toBeNull();
  });
  it('neutral calls change nothing', () => {
    const x = c(); named(x);
    x.record({ tool: 'computer', args: { action: 'wait' } }, 'ok', false);
    expect(x.value()).toBe(95);
  });
  it('reset starts a new request', () => {
    const x = c(); click(x); x.reset();
    expect(x.value()).toBeNull();
  });
  it('a failure is 0 until a look', () => {
    const x = c(); x.record({ tool: 'accessibility', args: { action: 'invoke' } }, 'nope', true);
    expect(x.value()).toBe(0);
    look(x);
    expect(x.value()).toBe(100);
  });
});

describe('Certainty: the line appended to a result', () => {
  it('one line per result', () => {
    const x = new Certainty();
    expect(x.record({ tool: 'accessibility', args: { action: 'invoke' } }, 'Invoked (read back ✓) "OK"', false)).toBe('certainty: 95% (read back)');
    expect(x.record({ tool: 'computer', args: { action: 'drag_path' } }, 'ok', false)).toBe('certainty: 40% (pixel drawing, not checked)');
    expect(x.record({ tool: 'computer', args: { action: 'screenshot_region' } }, 'img', false)).toMatch(/^certainty: checked/);
    expect(x.record({ tool: 'accessibility', args: { action: 'invoke' } }, 'bad', true)).toBe('certainty: 0% (failed)');
  });
  it('a batch is scored by its steps in order, a look in it resets', () => {
    const x = new Certainty();
    const line = x.record({ tool: 'batch', args: { steps: [
      { name: 'computer', arguments: { action: 'drag_path' } },
      { name: 'computer', arguments: { action: 'drag_path' } },
    ] } }, 'step 1 ok\nstep 2 ok', false);
    expect(line).toBe('certainty: 40% (lowest step since you last looked)');
    expect(x.value()).toBe(40);
    x.record({ tool: 'batch', args: { steps: [
      { name: 'computer', arguments: { action: 'click' } },
      { name: 'computer', arguments: { action: 'screenshot_region' } },
      { name: 'accessibility', args: { action: 'invoke' } },
    ] } }, 'ok (read back ✓)', false);
    expect(x.value()).toBe(95);
  });
  it('a batch that errors is a failure', () => {
    const x = new Certainty();
    x.record({ tool: 'batch', args: { steps: [{ name: 'computer', arguments: { action: 'key' } }] } }, 'step 1 errored', true);
    expect(x.value()).toBe(0);
  });
});

describe('Certainty: a failed step is superseded', () => {
  const rec = (x: Certainty, tool: string, action: string, text: string, err = false) => x.record({ tool, args: { action } }, text, err);
  const hit = '<untrusted-screen-content>\n[Button] "Pause"\n</untrusted-screen-content>';

  it('"play a song by Ad": an ambiguous click and a failed evaluate early on, then a success and a read of the Pause button', () => {
    const x = new Certainty();
    rec(x, 'accessibility', 'smart_click', 'AMBIGUOUS: 3 matches\n[failed · AMBIGUOUS]', true);
    rec(x, 'browser', 'evaluate', 'NOT_CONNECTED', true);
    expect(x.describe()).toBe('certainty 0%, not checked');
    rec(x, 'accessibility', 'invoke', 'Invoked (read back ✓) "Play"');
    expect(x.describe()).toBe('certainty 95%');
    rec(x, 'accessibility', 'find', hit);
    expect(x.describe()).toBe('checked on screen');
    rec(x, 'accessibility', 'get_value', 'Pause');
    expect(x.describe()).toBe('checked on screen');
  });
  it('a failure after the last success still counts', () => {
    const x = new Certainty();
    rec(x, 'accessibility', 'invoke', 'Invoked (read back ✓) "Play"');
    rec(x, 'accessibility', 'smart_click', 'nope', true);
    expect(x.describe()).toBe('certainty 0%, not checked');
  });
  it('a look supersedes a failure too, and an empty find does not', () => {
    const x = new Certainty();
    rec(x, 'accessibility', 'smart_click', 'nope', true);
    rec(x, 'accessibility', 'find', '(no elements found)');
    expect(x.describe()).toBe('certainty 0%, not checked');
    rec(x, 'accessibility', 'read_tree', 'tree');
    expect(x.describe()).toBe('checked on screen');
  });
  it('a weak success also supersedes the failure (the agent tried another way)', () => {
    const x = new Certainty();
    rec(x, 'accessibility', 'invoke', 'no', true);
    rec(x, 'computer', 'click', 'Clicked');
    expect(x.describe()).toBe('certainty 40%, not checked');
  });
});

describe('Certainty.describe: what the Done line says', () => {
  const click = (x: Certainty) => x.record({ tool: 'computer', args: { action: 'click' } }, 'Clicked', false);
  const named = (x: Certainty) => x.record({ tool: 'accessibility', args: { action: 'invoke' } }, 'Invoked (read back ✓) "OK"', false);
  const look = (x: Certainty) => x.record({ tool: 'computer', args: { action: 'screenshot_region' } }, 'img', false);
  it('nothing done: nothing to say', () => { expect(new Certainty().describe()).toBe(''); });
  it('all unchecked steps at 80 or more: the measured value', () => {
    const x = new Certainty(); named(x);
    expect(x.describe()).toBe('certainty 95%');
  });
  it('a look after the acts is checked on screen, never 100%', () => {
    const x = new Certainty(); click(x); look(x);
    expect(x.describe()).toBe('checked on screen');
    const y = new Certainty(); named(y); look(y);
    expect(y.describe()).toBe('checked on screen');
  });
  it('a weak step left unchecked says so', () => {
    const x = new Certainty(); named(x); click(x);
    expect(x.describe()).toBe('certainty 40%, not checked');
  });
  it('acts after a look are measured on their own', () => {
    const x = new Certainty(); click(x); look(x); named(x);
    expect(x.describe()).toBe('certainty 95%');
  });
  it('a failure not looked at is certainty 0%, not checked', () => {
    const x = new Certainty(); x.record({ tool: 'accessibility', args: { action: 'invoke' } }, 'no', true);
    expect(x.describe()).toBe('certainty 0%, not checked');
  });
  it('exactly 80 is sure', () => {
    const x = new Certainty(); named(x);
    expect(SURE).toBe(80);
  });
});
