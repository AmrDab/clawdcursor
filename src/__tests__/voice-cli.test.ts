/**
 * `clawdcursor realtime` in core: the command is registered with its options and hands them to the add-on loader
 * (addons.ts), which needs consent first and then the add-on.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const addons = vi.hoisted(() => ({ runVoiceCommand: vi.fn(async () => 0), runHotkeyCommand: vi.fn(async (_k?: string, _o?: unknown) => 0) }));
vi.mock('../surface/addons', async importOriginal => ({ ...(await importOriginal<typeof import('../surface/addons')>()), runVoiceCommand: addons.runVoiceCommand, runHotkeyCommand: addons.runHotkeyCommand }));
// The first start in a terminal asks the one-time consent (onboarding.ts); here it is given unless a test says otherwise.
const consent = vi.hoisted(() => ({ given: true, answer: true, asked: 0 }));
vi.mock('../surface/onboarding', async importOriginal => ({
  ...(await importOriginal<typeof import('../surface/onboarding')>()),
  hasConsent: () => consent.given,
  runOnboarding: async () => { consent.asked++; return consent.answer; },
}));
vi.mock('../surface/skill-register', () => ({ registerSkills: () => ({ registered: 0, results: [] }) }));

describe('cli wiring', () => {
  const argv = process.argv;
  beforeEach(() => { vi.resetModules(); addons.runVoiceCommand.mockClear(); addons.runHotkeyCommand.mockClear(); });
  afterEach(() => { process.argv = argv; vi.restoreAllMocks(); });

  it('`realtime --agent codex --hotkey Ctrl+Shift+F9 --save-audio d --yes` passes its options to runVoiceCommand and exits with its code', async () => {
    process.argv = ['node', 'cli.js', 'realtime', '--agent', 'codex', '--hotkey', 'Ctrl+Shift+F9', '--save-audio', 'd', '--yes'];
    const exit = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
    await import('../surface/cli');
    await vi.waitFor(() => expect(exit).toHaveBeenCalled());
    expect(addons.runVoiceCommand).toHaveBeenCalledWith({ agent: 'codex', hotkey: 'Ctrl+Shift+F9', saveAudio: 'd', yes: true, instant: true });
    expect(exit).toHaveBeenCalledWith(0);
  });
  it('`clawdcursor` alone in a terminal starts realtime', async () => {
    process.argv = ['node', 'cli.js'];
    const tty = (s: NodeJS.ReadStream | NodeJS.WriteStream, v: boolean) => Object.defineProperty(s, 'isTTY', { value: v, configurable: true });
    const was = [process.stdin.isTTY, process.stdout.isTTY];
    tty(process.stdin, true); tty(process.stdout, true);
    const exit = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
    try {
      await import('../surface/cli');
      await vi.waitFor(() => expect(exit).toHaveBeenCalled());
      expect(addons.runVoiceCommand).toHaveBeenCalledWith({ instant: true });
    } finally { tty(process.stdin, !!was[0]); tty(process.stdout, !!was[1]); }
  });
  it('no consent yet, in a terminal: realtime asks for it, goes on after a yes and exits after a no', async () => {
    const tty = (s: NodeJS.ReadStream | NodeJS.WriteStream, v: boolean) => Object.defineProperty(s, 'isTTY', { value: v, configurable: true });
    const was = [process.stdin.isTTY, process.stdout.isTTY];
    tty(process.stdin, true); tty(process.stdout, true);
    try {
      for (const answer of [true, false]) {
        vi.resetModules(); addons.runVoiceCommand.mockClear();
        Object.assign(consent, { given: false, answer, asked: 0 });
        process.argv = ['node', 'cli.js', 'realtime'];
        const exit = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
        await import('../surface/cli');
        await vi.waitFor(() => expect(exit).toHaveBeenCalled());
        expect(consent.asked).toBe(1);
        if (answer) expect(addons.runVoiceCommand).toHaveBeenCalled();
        else { expect(exit).toHaveBeenCalledWith(1); expect(addons.runVoiceCommand).not.toHaveBeenCalled(); }
        exit.mockRestore();
      }
    } finally { tty(process.stdin, !!was[0]); tty(process.stdout, !!was[1]); Object.assign(consent, { given: true, answer: true }); }
  });
  it('`hotkey` and `hotkey Ctrl+Alt+F9` go to the hotkey command', async () => {
    for (const [args, keys] of [[['hotkey'], undefined], [['hotkey', 'Ctrl+Alt+F9'], 'Ctrl+Alt+F9']] as const) {
      vi.resetModules(); addons.runHotkeyCommand.mockClear();
      process.argv = ['node', 'cli.js', ...args];
      const exit = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
      await import('../surface/cli');
      await vi.waitFor(() => expect(exit).toHaveBeenCalled());
      expect(addons.runHotkeyCommand.mock.calls[0][0]).toBe(keys);
      exit.mockRestore();
    }
  });
  it('`realtime --model opus` passes the model', async () => {
    process.argv = ['node', 'cli.js', 'realtime', '--model', 'opus'];
    const exit = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
    await import('../surface/cli');
    await vi.waitFor(() => expect(exit).toHaveBeenCalled());
    expect(addons.runVoiceCommand).toHaveBeenCalledWith({ model: 'opus', instant: true });
  });
  it('`realtime --no-instant` turns the instant commands off', async () => {
    process.argv = ['node', 'cli.js', 'realtime', '--no-instant'];
    const exit = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
    await import('../surface/cli');
    await vi.waitFor(() => expect(exit).toHaveBeenCalled());
    expect(addons.runVoiceCommand).toHaveBeenCalledWith({ instant: false });
  });
  it('`realtime` alone leaves the instant commands on', async () => {
    process.argv = ['node', 'cli.js', 'realtime'];
    const exit = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
    await import('../surface/cli');
    await vi.waitFor(() => expect(exit).toHaveBeenCalled());
    expect(addons.runVoiceCommand).toHaveBeenCalledWith({ instant: true });
  });
});
