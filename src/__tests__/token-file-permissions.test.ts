/**
 * The daemon token grants full control of the desktop, so its file must be private to the owner
 * even when an older version (or a loose umask) left it readable by others.
 */
import { describe, it, expect } from 'vitest';
import * as fs from 'fs';
import { TOKEN_PATH, DATA_DIR } from '../paths';
import { initServerToken } from '../surface/auth';

describe.skipIf(process.platform === 'win32')('token file permissions', () => {
  it('tightens an existing world-readable token file to 0600', () => {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.writeFileSync(TOKEN_PATH, 'old', { mode: 0o644 });
    fs.chmodSync(TOKEN_PATH, 0o644);
    const token = initServerToken();
    expect(fs.readFileSync(TOKEN_PATH, 'utf-8')).toBe(token);
    expect(fs.statSync(TOKEN_PATH).mode & 0o777).toBe(0o600);
  });
});
