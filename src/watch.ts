#!/usr/bin/env node
// Local, read-only companion CLI. It is never exposed as an MCP tool.
import { constants } from 'node:fs';
import { open, realpath, stat } from 'node:fs/promises';
import type { FileHandle } from 'node:fs/promises';
import { basename, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { StringDecoder } from 'node:string_decoder';
import { setTimeout as pause } from 'node:timers/promises';
import { LogFormatter } from './logs/log-formatter.js';
import { AnsiFilter } from './logs/ansi-filter.js';

interface Options { path: string; once: boolean; full: boolean; color: boolean }
function options(args: string[]): Options | undefined {
  let once = false, full = false, color = process.stdout.isTTY === true, path: string | undefined, positional = false;
  for (const arg of args) {
    if (!positional && (arg === '--help' || arg === '-h')) return undefined;
    if (!positional && arg === '--') { positional = true; continue; }
    if (!positional && (arg === '-n' || arg === '--once')) once = true;
    else if (!positional && arg === '--full') full = true;
    else if (!positional && arg === '--color') color = true;
    else if (!positional && arg === '--no-color') color = false;
    else if ((!positional && arg.startsWith('-')) || path !== undefined) throw new Error('Invalid arguments');
    else path = arg;
  }
  path ??= '/tmp/glm-agent-latest.log';
  if (/[\x00-\x1f\x7f]/.test(path)) throw new Error('Invalid log path');
  return { path: resolve(path), once, full, color };
}
async function openLog(path: string): Promise<{ handle: FileHandle; path: string }> {
  // The user-selected latest-log alias may be a symlink. Resolve it explicitly;
  // MCP-managed paths continue to use their separate, stricter validation.
  const canonical = await realpath(path);
  const handle = await open(canonical, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const info = await handle.stat();
    if (!info.isFile() || info.uid !== process.getuid?.()) throw new Error('Not an owned regular log file');
    return { handle, path: canonical };
  } catch (error) { await handle.close(); throw error; }
}

export async function watchLog(input: Options, signal: AbortSignal): Promise<void> {
  let file = await openLog(input.path), position = 0;
  let decoder = new StringDecoder('utf8'), filter = new AnsiFilter(), formatter = new LogFormatter(undefined, { compact: !input.full });
  const buffer = Buffer.alloc(16 * 1024);
  const swallowOutputError = () => {}; process.stdout.on('error', swallowOutputError);
  async function write(text: string): Promise<void> {
    const safe = filter.push(text);
    const display = input.color ? safe : safe.replace(/\x1b\[[0-9;:]*m/g, '');
    if (!display) return;
    await new Promise<void>((done, fail) => {
      const timer = setTimeout(() => fail(new Error('Output stalled')), 15000);
      process.stdout.write(display, error => { clearTimeout(timer); if (error) fail(error); else done(); });
    });
  }
  try {
    const snapshotEnd = input.once ? (await file.handle.stat()).size : undefined;
    await write(`\x1b[36m╭─ GLM LOG\x1b[0m  ${basename(input.path)}\n\x1b[2m│ ${input.once ? 'Snapshot' : 'Following'} · ${input.full ? 'full details' : 'compact progress'}\x1b[0m\n\x1b[36m╰──────────────────────\x1b[0m\n\n`);
    while (!signal.aborted) {
      const info = await file.handle.stat();
      if (info.size < position) {
        if (input.once) break;
        await write(formatter.end()); position = 0; decoder = new StringDecoder('utf8');
        filter = new AnsiFilter(); formatter = new LogFormatter(undefined, { compact: !input.full });
      }
      const length = snapshotEnd === undefined ? buffer.length : Math.min(buffer.length, Math.max(0, snapshotEnd - position));
      if (!length) break;
      const { bytesRead } = await file.handle.read(buffer, 0, length, position);
      if (bytesRead) { position += bytesRead; await write(formatter.push(decoder.write(buffer.subarray(0, bytesRead)))); continue; }
      if (input.once) break;
      await write(formatter.flushPartial());
      try {
        const currentPath = await realpath(input.path), current = await stat(currentPath);
        if (currentPath !== file.path || current.ino !== info.ino || current.dev !== info.dev) {
          const replacement = await openLog(input.path);
          try { await write(formatter.end()); await file.handle.close(); }
          catch (error) { await replacement.handle.close(); throw error; }
          file = replacement;
          position = 0; decoder = new StringDecoder('utf8'); filter = new AnsiFilter();
          formatter = new LogFormatter(undefined, { compact: !input.full });
          await write('\nLog rotated · following the new file\n');
          continue;
        }
      } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
      try { await pause(100, undefined, { signal }); } catch (error) { if ((error as Error).name !== 'AbortError') throw error; }
    }
    await write(formatter.push(decoder.end()) + formatter.end());
    await write(`\n\x1b[2m${input.once ? 'End of snapshot' : 'Viewer stopped'} · ${formatter.records.toLocaleString('en-US')} records · source log unchanged\x1b[0m\n`);
  } finally { await file.handle.close(); process.stdout.off('error', swallowOutputError); }
}

// npm exposes bin entries through symlinks; compare their canonical targets.
if (process.argv[1] && await realpath(fileURLToPath(import.meta.url)) === await realpath(resolve(process.argv[1]))) {
  const stop = new AbortController();
  const handlers = new Map<NodeJS.Signals, () => void>();
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) { const handler = () => stop.abort(); handlers.set(signal, handler); process.once(signal, handler); }
  try {
    const input = options(process.argv.slice(2));
    if (input) await watchLog(input, stop.signal);
    else process.stdout.write('Usage: glm-watch [-n|--once] [--full] [--color|--no-color] [logfile]\nReads local logs only. Follow mode stops with Ctrl-C; it never stops the agent.\n');
  } catch {
    process.stderr.write('glm-watch: could not read the log or write its display. Check the path/ownership; use --help for usage.\n'); process.exitCode = 1;
  } finally { for (const [signal, handler] of handlers) process.off(signal, handler); }
}
