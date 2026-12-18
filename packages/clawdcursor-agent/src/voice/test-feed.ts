/** A local test hook (CLAWD_REALTIME_TEST_FEED=<file>, run.ts): each complete line appended to the file after start is handled as if spoken after a tap. */
import * as fs from 'fs';

export function watchTestFeed(file: string, onLine: (line: string) => void, pollMs = 200): () => void {
  let offset = 0;
  try { offset = fs.statSync(file).size; } catch { /* not there yet: all of it will be new */ }
  let rest = '';
  const timer = setInterval(() => {
    try {
      const fd = fs.openSync(file, 'r');   // the size is read from the open file, never from the path before opening it
      try {
        const size = fs.fstatSync(fd).size;
        if (size < offset) { offset = 0; rest = ''; }
        if (size === offset) return;
        const buf = Buffer.alloc(size - offset);
        const n = fs.readSync(fd, buf, 0, buf.length, offset);
        offset += n;
        const parts = (rest + buf.subarray(0, n).toString('utf8')).split(/\r?\n/);
        rest = parts.pop() ?? '';
        for (const l of parts) if (l.trim()) onLine(l.trim());
      } finally { fs.closeSync(fd); }
    } catch { /* missing until it appears */ }
  }, pollMs);
  timer.unref?.();
  return () => clearInterval(timer);
}
