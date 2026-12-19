import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';

// Realtime's first start in a terminal asks the one-time consent itself: install to talking is two commands.
const h = vi.hoisted(() => ({ home: '', answer: 'y' }));
vi.mock('os', async orig => ({ ...(await orig<typeof import('os')>()), homedir: () => h.home }));
vi.mock('readline', () => ({
  createInterface: () => ({ question: (_q: string, cb: (a: string) => void) => cb(h.answer), close: () => undefined }),
}));

let out: string[];
const tty = { in: process.stdin.isTTY, out: process.stdout.isTTY };
beforeEach(() => {
  const os = require('os') as typeof import('os');
  h.home = fs.mkdtempSync(path.join(os.tmpdir(), 'clawdcursor-consent-'));
  vi.resetModules();
  out = [];
  vi.spyOn(console, 'log').mockImplementation((...a: unknown[]) => { out.push(a.join(' ')); });
  vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
  Object.defineProperty(process.stdin, 'isTTY', { value: true, configurable: true });
  Object.defineProperty(process.stdout, 'isTTY', { value: true, configurable: true });
});
afterEach(() => {
  vi.restoreAllMocks();
  Object.defineProperty(process.stdin, 'isTTY', { value: tty.in, configurable: true });
  Object.defineProperty(process.stdout, 'isTTY', { value: tty.out, configurable: true });
  fs.rmSync(h.home, { recursive: true, force: true });
});

describe('realtime asks the one-time consent in the terminal', () => {
  it('yes: consent is saved and realtime goes on, with no MCP next-steps panel', async () => {
    h.answer = 'y';
    const { runOnboarding, hasConsent } = await import('../surface/onboarding');
    expect(hasConsent()).toBe(false);
    expect(await runOnboarding('realtime')).toBe(true);
    expect(hasConsent()).toBe(true);
    const text = out.join('\n');
    expect(text).toContain('You are starting realtime');
    expect(text).toContain('Consent saved');
    expect(text).not.toContain('Next steps');
  });

  it('no: nothing is saved and realtime does not start', async () => {
    h.answer = 'n';
    const { runOnboarding, hasConsent } = await import('../surface/onboarding');
    expect(await runOnboarding('realtime')).toBe(false);
    expect(hasConsent()).toBe(false);
  });
});
