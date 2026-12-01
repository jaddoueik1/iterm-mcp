import { StringDecoder } from 'node:string_decoder';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { setTimeout as pause } from 'node:timers/promises';
import type { FileHandle } from 'node:fs/promises';
import type { Writable } from 'node:stream';
import { z } from 'zod';
import { agentId, finalStatus, label, uuid } from '../security/input-validation.js';
import { privateDirectory, readJson, safeFile } from '../security/path-validation.js';
import { AnsiFilter } from './ansi-filter.js';
import { agentFooter, agentHeader, LogFormatter } from './log-formatter.js';

const controlSchema = z.strictObject({
  phase: z.enum(['waiting', 'active', 'finished', 'stopped']), workspaceId: uuid, paneId: uuid,
  agentId: agentId.optional(), agentName: label(120).optional(), taskDescription: label(500).optional(),
  status: finalStatus.optional(), exitCode: z.number().int().optional(),
});

export async function runViewer(root: string, instanceId: string, workspaceId: string, paneId: string, output: Writable = process.stdout, signal?: AbortSignal, pollMs = 100): Promise<void> {
  for (const id of [instanceId, workspaceId, paneId]) uuid.parse(id);
  await privateDirectory(root); await privateDirectory(join(root, 'logs')); await privateDirectory(join(root, 'state'));
  const instanceDir = join(root, 'state', instanceId), panesDir = join(instanceDir, 'panes');
  await privateDirectory(instanceDir); await privateDirectory(panesDir);
  const buffer = Buffer.alloc(16 * 1024);
  let log: FileHandle | undefined, position = 0, decoder = new StringDecoder('utf8'), filter = new AnsiFilter(), formatter = new LogFormatter();
  let startedAt = Date.now();
  let activeId: string | undefined, finished = false;
  const onError = () => {}; output.on('error', onError);
  async function write(text: string): Promise<void> {
    if (!text) return;
    for (let start = 0; start < text.length;) {
      let end = Math.min(start + 8192, text.length);
      if (end < text.length && text.charCodeAt(end - 1) >= 0xd800 && text.charCodeAt(end - 1) <= 0xdbff) end--;
      const chunk = text.slice(start, end);
      await new Promise<void>((done, fail) => {
        const timer = setTimeout(() => fail(new Error('Terminal output stalled')), 15000);
        output.write(chunk, e => { clearTimeout(timer); if (e) fail(e); else done(); });
      });
      start = end;
    }
  }
  try {
    await write('\x1b[2mGLM agent monitor · waiting for logs…\x1b[0m\r\n');
    while (!signal?.aborted) {
      await privateDirectory(root); await privateDirectory(join(root, 'state')); await privateDirectory(instanceDir); await privateDirectory(panesDir);
      const lease = await safeFile(join(instanceDir, 'lease.json'));
      const heartbeat = (await lease.stat()).mtimeMs; await lease.close();
      if (Date.now() - heartbeat > 15000) return;
      const control = controlSchema.parse(await readJson(join(panesDir, `${paneId}.json`), 8192));
      if (control.workspaceId !== workspaceId || control.paneId !== paneId) throw new Error('Invalid pane control identity');
      if (control.phase === 'stopped') return;
      if (control.phase !== 'waiting') {
        if (!control.agentId || !control.agentName) throw new Error('Missing agent metadata');
        if (activeId && activeId !== control.agentId) throw new Error('Agent identity changed');
        if (!log) {
          const dir = join(root, 'logs', workspaceId);
          await privateDirectory(join(root, 'logs')); await privateDirectory(dir);
          log = await safeFile(join(dir, `${control.agentId}.log`)); activeId = control.agentId;
          startedAt = Date.now();
          await write(agentHeader(control.agentName, control.agentId, control.taskDescription));
        }
        const size = (await log.stat()).size;
        if (size < position) {
          await write(filter.push(formatter.end()));
          position = 0; decoder = new StringDecoder('utf8'); filter = new AnsiFilter(); formatter = new LogFormatter();
        }
        const { bytesRead } = await log.read(buffer, 0, buffer.length, position);
        if (bytesRead) { position += bytesRead; await write(filter.push(formatter.push(decoder.write(buffer.subarray(0, bytesRead))))); continue; }
        if (control.phase === 'finished' && !finished) {
          await write(filter.push(formatter.push(decoder.end()) + formatter.end()));
          await write(agentFooter(control.status ?? 'completed', control.exitCode, Date.now() - startedAt, formatter.records, position));
          finished = true;
        } else await write(filter.push(formatter.flushPartial()));
      }
      try { await pause(pollMs, undefined, signal ? { signal } : {}); } catch (e) { if ((e as Error).name !== 'AbortError') throw e; }
    }
  } finally { await log?.close(); output.off('error', onError); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const args = process.argv.slice(2);
  const stop = new AbortController();
  for (const event of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) process.once(event, () => stop.abort());
  if (args.length !== 4) process.exitCode = 1;
  else runViewer(args[0]!, args[1]!, args[2]!, args[3]!, process.stdout, stop.signal).catch(() => {
    process.stderr.write('GLM monitor viewer stopped: control, lease, or log unavailable.\n'); process.exitCode = 1;
  });
}
