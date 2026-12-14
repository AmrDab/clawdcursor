/**
 * Key normalization tests — verify normalizeKey handles edge cases
 * and provides clear error messages for invalid input.
 */

import { describe, it, expect } from 'vitest';
import { modifierOf, normalizeKey, playwrightChords } from '../platform/keys';

describe('normalizeKey', () => {
  describe('valid inputs', () => {
    it('normalizes common key names', () => {
      expect(normalizeKey('enter')).toBe('Return');
      expect(normalizeKey('return')).toBe('Return');
      expect(normalizeKey('esc')).toBe('Escape');
      expect(normalizeKey('escape')).toBe('Escape');
      expect(normalizeKey('backspace')).toBe('Backspace');
      expect(normalizeKey('delete')).toBe('Delete');
      expect(normalizeKey('tab')).toBe('Tab');
    });

    it('normalizes modifier keys', () => {
      expect(normalizeKey('ctrl')).toBe('Control');
      expect(normalizeKey('control')).toBe('Control');
      expect(normalizeKey('shift')).toBe('Shift');
      expect(normalizeKey('alt')).toBe('Alt');
      expect(normalizeKey('option')).toBe('Alt');
    });

    it('normalizes function keys', () => {
      expect(normalizeKey('f1')).toBe('F1');
      expect(normalizeKey('f5')).toBe('F5');
      expect(normalizeKey('f12')).toBe('F12');
    });

    it('passes through single characters unchanged', () => {
      expect(normalizeKey('a')).toBe('a');
      expect(normalizeKey('Z')).toBe('Z');
      expect(normalizeKey('5')).toBe('5');
      expect(normalizeKey('*')).toBe('*');
    });

    it('handles arrow keys', () => {
      expect(normalizeKey('up')).toBe('Up');
      expect(normalizeKey('down')).toBe('Down');
      expect(normalizeKey('left')).toBe('Left');
      expect(normalizeKey('right')).toBe('Right');
    });
  });

  describe('invalid inputs', () => {
    it('throws on undefined', () => {
      expect(() => normalizeKey(undefined as any)).toThrow(/expected non-empty string/);
    });

    it('throws on null', () => {
      expect(() => normalizeKey(null as any)).toThrow(/expected non-empty string/);
    });

    it('throws on empty string', () => {
      expect(() => normalizeKey('')).toThrow(/expected non-empty string/);
    });

    it('throws on non-string types', () => {
      expect(() => normalizeKey(123 as any)).toThrow(/expected non-empty string/);
      expect(() => normalizeKey({} as any)).toThrow(/expected non-empty string/);
      expect(() => normalizeKey([] as any)).toThrow(/expected non-empty string/);
    });
  });
});

describe('modifierOf — one alias table for every executor', () => {
  it.each([
    ['opt', 'alt'], ['option', 'alt'], ['alt', 'alt'], ['ctrl', 'ctrl'], ['Control', 'ctrl'], ['shift', 'shift'],
    ['super', 'super'], [' Super ', 'super'],
  ])('%s is %s on every OS', (token, mod) => {
    for (const os of ['darwin', 'linux', 'win32'] as const) expect(modifierOf(token, os)).toBe(mod);
  });

  it('win / windows / super_l / command_l are Super off the Mac, and no modifier on it (win+q must not be Cmd+Q)', () => {
    for (const t of ['win', 'windows', 'super_l', 'command_l']) {
      expect(modifierOf(t, 'linux')).toBe('super');
      expect(modifierOf(t, 'win32')).toBe('super');
      expect(modifierOf(t, 'darwin')).toBeNull();
    }
  });

  it('mod is this OS\'s shortcut modifier; cmd / command / meta are Ctrl on Windows only', () => {
    expect(modifierOf('mod', 'darwin')).toBe('super');
    expect(modifierOf('mod', 'linux')).toBe('ctrl');
    expect(modifierOf('mod', 'win32')).toBe('ctrl');
    for (const t of ['cmd', 'command', 'meta']) {
      expect(modifierOf(t, 'darwin')).toBe('super');
      expect(modifierOf(t, 'linux')).toBe('super');
      expect(modifierOf(t, 'win32')).toBe('ctrl');
    }
  });

  it('anything else is no modifier (the executor refuses it rather than dropping it)', () => {
    for (const t of ['hyper', 'fn', 'x', 'enter', '']) expect(modifierOf(t, 'linux')).toBeNull();
  });
});

describe('playwrightChords (the browser tool\'s press)', () => {
  it('turns the spellings agents are taught into Playwright key names, one chord per press', () => {
    expect(playwrightChords('ctrl+a', 'win32')).toEqual(['Control+a']);
    expect(playwrightChords('enter', 'win32')).toEqual(['Enter']);
    expect(playwrightChords('Return', 'linux')).toEqual(['Enter']);
    expect(playwrightChords('mod+s', 'darwin')).toEqual(['ControlOrMeta+s']);
    expect(playwrightChords('esc', 'win32')).toEqual(['Escape']);
    expect(playwrightChords('down down end', 'win32')).toEqual(['ArrowDown', 'ArrowDown', 'End']);
    expect(playwrightChords('shift + tab', 'win32')).toEqual(['Shift+Tab']);
    expect(playwrightChords('arrowdown numpadenter Control+A F5', 'win32')).toEqual(['ArrowDown', 'NumpadEnter', 'Control+A', 'F5']);
  });

  it('cmd is Ctrl on Windows and Meta elsewhere, as the other key tools press it; win is Meta', () => {
    expect(playwrightChords('cmd+w', 'win32')).toEqual(['Control+w']);
    expect(playwrightChords('cmd+w', 'darwin')).toEqual(['Meta+w']);
    expect(playwrightChords('win', 'win32')).toEqual(['Meta']);
  });

  it('nothing to press is no chord', () => {
    expect(playwrightChords('  ', 'win32')).toEqual([]);
  });
});
