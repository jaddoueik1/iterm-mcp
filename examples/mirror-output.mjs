// Client-side example only. This module never starts or stops a process.
// Connect these transforms before the existing stdout/stderr consumers.
import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
import { Transform } from 'node:stream';

export async function createOutputMirrors(logFilePath, onWarning = () => {}) {
  let file, warned = false, pending = Promise.resolve();
  function warn() { if (!warned) { warned = true; onWarning('Monitoring log unavailable; original agent output continues.'); } }
  try {
    file = await open(logFilePath, constants.O_WRONLY | constants.O_APPEND | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const s = await file.stat();
    if (!s.isFile() || s.nlink !== 1 || s.uid !== process.getuid?.() || (s.mode & 0o077) !== 0) throw new Error('Unsafe log file');
  } catch { await file?.close(); file = undefined; warn(); }
  function mirror() {
    return new Transform({
      transform(chunk, encoding, done) {
        // Preserve original bytes and consumer behavior even if log mirroring fails.
        const forward = () => { this.push(chunk); done(); };
        pending = pending.then(async () => {
          if (warned || !file) return;
          try { await file.writeFile(chunk); } catch { warn(); }
        });
        void pending.then(forward);
      },
    });
  }
  return { stdout: mirror(), stderr: mirror(), async close() { await pending; await file?.close(); } };
}
