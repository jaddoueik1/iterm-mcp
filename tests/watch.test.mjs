import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, realpath, writeFile, readFile, rm, symlink, appendFile, rename } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { once } from 'node:events';
const run = promisify(execFile);
async function setup(t) {
  const dir = await mkdtemp(join(await realpath(tmpdir()), 'glm-watch-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}
test('glm-watch -n reads the requested producer log, summarizes tools and preserves source bytes', async t => {
  const dir = await setup(t), file = join(dir, 'agent.log');
  const source = [
    { type: 'system', subtype: 'init', model: 'test-model', cwd: '/work/project' },
    { type: 'assistant', message: { content: [{ type: 'tool_use', id: 'read', name: 'Read', input: { file_path: '/work/project/src/file.ts' } }] } },
    { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'read', content: 'PRIVATE_FILE_BODY\n'.repeat(2000) }] } },
  ].map(x => JSON.stringify(x)).join('\n') + '\n';
  await writeFile(file, source, { mode: 0o644 });
  const { stdout } = await run(process.execPath, ['--require', resolve('tests/network-guard.cjs'), 'dist/watch.js', '-n', file], { timeout: 5000 });
  assert.ok(stdout.includes('src/file.ts')); assert.ok(stdout.includes('RESULT'));
  assert.equal(stdout.includes('PRIVATE_FILE_BODY'), false); assert.ok(stdout.length < 2000);
  assert.equal(stdout.includes('\u001b'), false); assert.equal(await readFile(file, 'utf8'), source);
});
test('glm-watch keeps explicit full-detail mode and follows the producer latest-log symlink', async t => {
  const dir = await setup(t), file = join(dir, 'agent.log'), alias = join(dir, 'latest.log');
  await writeFile(file, JSON.stringify({ type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Bash', input: { command: 'first line\nFULL_DETAIL_MARKER' } }] } }) + '\n');
  await symlink(file, alias);
  const { stdout } = await run(process.execPath, ['dist/watch.js', '-n', '--full', alias]);
  assert.ok(stdout.includes('FULL_DETAIL_MARKER'));
});
test('glm-watch follows appended logs and exits on its own SIGTERM without touching the producer', async t => {
  const dir = await setup(t), file = join(dir, 'agent.log'); await writeFile(file, '');
  const child = spawn(process.execPath, [resolve('dist/watch.js'), file], { stdio: ['ignore', 'pipe', 'pipe'] });
  t.after(() => { if (child.exitCode === null) child.kill('SIGKILL'); });
  let output = ''; child.stdout.on('data', data => { output += data; });
  const exited = once(child, 'exit');
  await appendFile(file, JSON.stringify({ level: 'info', message: 'VISIBLE_PROGRESS' }) + '\n');
  const deadline = Date.now() + 3000;
  while (!output.includes('VISIBLE_PROGRESS') && Date.now() < deadline) await new Promise(r => setTimeout(r, 20));
  assert.ok(output.includes('VISIBLE_PROGRESS'));
  child.kill('SIGTERM'); const [code] = await exited; assert.equal(code, 0);
  assert.ok((await readFile(file, 'utf8')).includes('VISIBLE_PROGRESS'));
});

test('glm-watch snapshots stop at the initial byte boundary while a producer appends', async t => {
  const dir = await setup(t), file = join(dir, 'agent.log');
  await writeFile(file, 'initial record '.repeat(60000) + '\n');
  const child = spawn(process.execPath, [resolve('dist/watch.js'), '-n', file], { stdio: ['ignore', 'pipe', 'pipe'] });
  t.after(() => { if (child.exitCode === null) child.kill('SIGKILL'); });
  const exited = once(child, 'exit');
  await once(child.stdout, 'readable');
  // Keep stdout paused: backpressure prevents EOF before the append.
  await appendFile(file, 'APPENDED_AFTER_SNAPSHOT_STARTED\n');
  let output = ''; child.stdout.on('data', data => { output += data; });
  const [code] = await exited; assert.equal(code, 0);
  assert.ok(output.includes('End of snapshot')); assert.equal(output.includes('APPENDED_AFTER_SNAPSHOT_STARTED'), false);
  assert.ok((await readFile(file, 'utf8')).includes('APPENDED_AFTER_SNAPSHOT_STARTED'));
});

test('glm-watch follows truncation and rotation without changing either source file', async t => {
  const dir = await setup(t), file = join(dir, 'agent.log'); await writeFile(file, 'FIRST_RECORD_LONG_ENOUGH\n');
  const child = spawn(process.execPath, [resolve('dist/watch.js'), file], { stdio: ['ignore', 'pipe', 'pipe'] });
  t.after(() => { if (child.exitCode === null) child.kill('SIGKILL'); });
  const exited = once(child, 'exit'); let output = ''; child.stdout.on('data', data => { output += data; });
  const visible = async marker => {
    const deadline = Date.now() + 5000;
    while (!output.includes(marker) && Date.now() < deadline) await new Promise(r => setTimeout(r, 20));
    assert.ok(output.includes(marker));
  };
  await visible('FIRST_RECORD'); await writeFile(file, 'SHORT\n'); await visible('SHORT');
  await rename(file, file + '.old'); await writeFile(file, 'ROTATED_CONTENT\n'); await visible('ROTATED_CONTENT');
  child.kill('SIGTERM'); assert.equal((await exited)[0], 0);
  assert.equal(await readFile(file, 'utf8'), 'ROTATED_CONTENT\n'); assert.equal(await readFile(file + '.old', 'utf8'), 'SHORT\n');
});
