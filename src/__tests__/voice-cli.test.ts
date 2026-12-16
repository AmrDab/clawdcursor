/**
 * `clawdcursor realtime` in core: the command is registered with its options and hands them to the add-on loader
 * (addons.ts), which needs consent first and then the add-on.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const addons = vi.hoisted(() => ({ runVoiceCommand: vi.fn(async () => 0) }));
vi.mock('../surface/addons', async importOriginal => ({ ...(await importOriginal<typeof import('../surface/addons')>()), runVoiceCommand: addons.runVoiceCommand }));

describe('cli wiring', () => {
  const argv = process.argv;
  beforeEach(() => { vi.resetModules(); addons.runVoiceCommand.mockClear(); });
  afterEach(() => { process.argv = argv; vi.restoreAllMocks(); });

  it('`realtime --agent codex --hotkey Ctrl+Shift+F9 --save-audio d --yes` passes its options to runVoiceCommand and exits with its code', async () => {
    process.argv = ['node', 'cli.js', 'realtime', '--agent', 'codex', '--hotkey', 'Ctrl+Shift+F9', '--save-audio', 'd', '--yes'];
    const exit = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
    await import('../surface/cli');
    await vi.waitFor(() => expect(exit).toHaveBeenCalled());
    expect(addons.runVoiceCommand).toHaveBeenCalledWith({ agent: 'codex', hotkey: 'Ctrl+Shift+F9', saveAudio: 'd', yes: true, instant: true });
    expect(exit).toHaveBeenCalledWith(0);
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
