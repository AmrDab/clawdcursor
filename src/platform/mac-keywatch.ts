/**
 * The macOS key watcher behind realtime's global hotkey (scripts/mac/keywatch.swift), built and cached like the other helpers.
 * The add-on asks for its path through CoreContext.macKeyWatcher; null when it cannot be built (no swiftc / Command Line Tools).
 */
import * as path from 'path';
import { getPackageRoot } from '../paths';
import { devToolsInstalled, makeHelperBuilder } from './mac-ax';
import { macKeyWatchBinary } from './mac-swift-binary';

const KEYWATCH_SCRIPT = path.join(getPackageRoot(), 'scripts', 'mac', 'keywatch.swift');

/** The compiled watcher's path (built now if needed), or null. Never throws. */
export async function macKeyWatcherPath(): Promise<string | null> {
  try {
    return macKeyWatchBinary.cached(KEYWATCH_SCRIPT)
      ?? await makeHelperBuilder({ devToolsInstalled, compile: () => macKeyWatchBinary.compile(KEYWATCH_SCRIPT) })();
  } catch {
    return null;
  }
}
