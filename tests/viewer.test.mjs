import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, realpath, rm, appendFile, utimes, symlink, unlink, writeFile, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { Writable } from 'node:stream';
import { LogManager } from '../dist/logs/log-manager.js';
import { runViewer } from '../dist/logs/log-viewer.js';

test('fixed viewer streams bounded chunks, handles UTF-8/ANSI and displays metadata as data', async t => {
  const dir = await mkdtemp(join(await realpath(tmpdir()), 'glm-viewer-'));
  const logs = await LogManager.create(join(dir, 'monitor'));
  t.after(async () => { await logs.dispose(); await rm(dir, { recursive: true, force: true }); });
  const workspaceId = randomUUID(), paneId = randomUUID();
  const path = await logs.createLog(workspaceId, 'a');
  const control = { workspaceId, paneId, phase: 'active', agentId: 'a', agentName: '$(not a command)', taskDescription: '" & quit' };
  await logs.writeControl(control);
  let output = '', largest = 0;
  const stream = new Writable({ highWaterMark: 1, write(chunk, encoding, done) { largest = Math.max(largest, chunk.length); output += chunk.toString(); setTimeout(done, 1); } });
  const abort = new AbortController();
  const viewer = runViewer(logs.root, logs.instanceId, workspaceId, paneId, stream, abort.signal, 10);
  await appendFile(path, '\u001b[31m' + 'é'.repeat(50000) + '\u001b[0m\n\u001b]52;c;hidden\u0007');
  const deadline = Date.now() + 4000;
  while (!output.includes('\u001b[0m') && Date.now() < deadline) await new Promise(r => setTimeout(r, 10));
  await logs.writeControl({ ...control, phase: 'finished', status: 'completed', exitCode: 0 });
  while (!/completed/i.test(output) && Date.now() < deadline) await new Promise(r => setTimeout(r, 10));
  await logs.stopControl(workspaceId, paneId); await viewer;
  assert.ok(output.includes('$(not a command)')); assert.ok(output.includes('" & quit'));
  assert.ok(output.includes('é'.repeat(50000))); assert.ok(output.includes('\u001b[31m'));
  assert.match(output, /completed/i); assert.equal(output.includes('hidden'), false);
  assert.ok(largest <= 65536);
});

const plain = text => text.replace(/\u001b\[[0-9;:]*m/g, '');
async function capture(t, source, status = 'completed') {
  const dir = await mkdtemp(join(await realpath(tmpdir()), 'glm-pretty-viewer-'));
  const logs = await LogManager.create(join(dir, 'monitor'));
  const workspaceId = randomUUID(), paneId = randomUUID();
  const path = await logs.createLog(workspaceId, 'builder');
  const control = { workspaceId, paneId, phase: 'active', agentId: 'builder', agentName: 'Implementation agent', taskDescription: 'Make logs easier to follow' };
  await logs.writeControl(control); await appendFile(path, source);
  let output = '';
  const stream = new Writable({ write(chunk, encoding, done) { output += chunk.toString(); done(); } });
  const abort = new AbortController();
  const viewer = runViewer(logs.root, logs.instanceId, workspaceId, paneId, stream, abort.signal, 10);
  t.after(async () => { abort.abort(); await viewer.catch(() => {}); await logs.dispose(); await rm(dir, { recursive: true, force: true }); });
  await logs.writeControl({ ...control, phase: 'finished', status, exitCode: status === 'failed' ? 1 : 0 });
  const deadline = Date.now() + 3000;
  while (!new RegExp(status, 'i').test(plain(output)) && Date.now() < deadline) await new Promise(r => setTimeout(r, 10));
  await logs.stopControl(workspaceId, paneId); await viewer;
  assert.equal(await readFile(path, 'utf8'), source, 'Presentation never rewrites the original agent log');
  return { output, text: plain(output) };
}

test('viewer gives plain text a clear agent header, timestamps, severity and completion summary', async t => {
  const { text, output } = await capture(t, 'Starting work\n[WARN] Retrying a file\nERROR: Could not read source\n', 'failed');
  assert.ok(text.includes('Implementation agent')); assert.ok(text.includes('builder')); assert.ok(text.includes('Make logs easier to follow'));
  assert.match(text, /\d{2}:\d{2}:\d{2}.*Starting work/);
  assert.ok(text.includes('[WARN] Retrying a file')); assert.ok(text.includes('ERROR: Could not read source'));
  assert.match(text, /FAILED/); assert.match(text, /exit 1/); assert.match(text, /Elapsed/); assert.match(text, /bytes|KiB/);
  assert.match(output, /\u001b\[31m/);
});

test('viewer renders JSONL messages, thoughts, tools, results and generic JSON readably', async t => {
  const source = [
    { level: 'info', message: 'Scanning source files' },
    { type: 'assistant', message: { content: [{ type: 'thinking', thinking: 'Check the implementation first' }, { type: 'text', text: 'I found the source' }, { type: 'tool_use', name: 'read_file', input: { path: 'src/index.ts' } }] } },
    { type: 'tool_result', content: 'Read 12 lines' },
    { type: 'result', result: 'Updated the formatter' },
    { custom: { count: 2, ready: true } },
  ].map(x => JSON.stringify(x)).join('\n') + '\n';
  const { text } = await capture(t, source);
  for (const word of ['INFO', 'THINK', 'ASSIST', 'TOOL', 'RESULT', 'read_file', 'src/index.ts', 'Read 12 lines', 'Updated the formatter']) assert.ok(text.includes(word), word);
  assert.ok(text.includes('Check the implementation first'));
  assert.equal(text.includes('"type":"assistant"'), false);
  assert.match(text, /"custom": \{/); assert.match(text, /\s{2,}"count": 2/);
});

test('viewer joins streamed JSON token deltas into readable text and filters decoded terminal commands', async t => {
  const source = [
    { choices: [{ delta: { reasoning_content: 'Inspect ' } }] },
    { choices: [{ delta: { reasoning_content: 'the code' } }] },
    { choices: [{ delta: { content: 'Hello ' } }] },
    { choices: [{ delta: { content: 'world' } }] },
    { type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: '!' } } },
    { level: 'error', message: 'Bad output \u001b]52;c;DO_NOT_DISPLAY\u0007 still visible' },
  ].map(x => JSON.stringify(x)).join('\n');
  const { text } = await capture(t, source);
  assert.ok(text.includes('Inspect the code')); assert.ok(text.includes('Hello world!'));
  assert.equal(text.includes('DO_NOT_DISPLAY'), false); assert.ok(text.includes('still visible'));
});

test('viewer exits on a stale server lease and rejects symbolic-link control escapes', async t => {
  const dir = await mkdtemp(join(await realpath(tmpdir()), 'glm-viewer-lease-'));
  const logs = await LogManager.create(join(dir, 'monitor'));
  t.after(async () => { await logs.dispose(); await rm(dir, { recursive: true, force: true }); });
  const workspaceId = randomUUID(), paneId = randomUUID();
  await logs.writeControl({ workspaceId, paneId, phase: 'waiting' });
  await logs.dispose();
  const leasePath = join(logs.instanceDir, 'lease.json'), old = new Date(Date.now() - 20000);
  await utimes(leasePath, old, old);
  const output = new Writable({ write(chunk, encoding, done) { done(); } });
  await runViewer(logs.root, logs.instanceId, workspaceId, paneId, output);
  const now = new Date(); await utimes(leasePath, now, now);
  const controlPath = join(logs.instanceDir, 'panes', `${paneId}.json`);
  await unlink(controlPath);
  const foreign = join(dir, 'foreign'); await writeFile(foreign, 'private', { mode: 0o600 });
  await symlink(foreign, controlPath);
  await assert.rejects(runViewer(logs.root, logs.instanceId, workspaceId, paneId, output));
});
