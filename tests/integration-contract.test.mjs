import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, realpath, rm, writeFile, readFile, readdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { finished } from 'node:stream/promises';
import { createOutputMirrors } from '../examples/mirror-output.mjs';

test('client output mirroring preserves consumers, stderr, exit code and exactly one agent launch', async t => {
  const base = await mkdtemp(join(await realpath(tmpdir()), 'glm-exactly-once-'));
  t.after(() => rm(base, { recursive: true, force: true }));
  const log = join(base, 'agent.log'), count = join(base, 'launch-count'); await writeFile(log, '', { mode: 0o600 });
  const mirrors = await createOutputMirrors(log, () => assert.fail('Log should be available'));
  // This fake agent is launched by the TEST orchestrator exactly once, never by server code.
  const child = spawn(process.execPath, ['-e', "require('node:fs').appendFileSync(process.argv[1], '1');process.stdout.write('original stdout\\n');process.stderr.write('original stderr\\n');process.exitCode=7", count], { env: { PATH: '/usr/bin:/bin' } });
  const exited = once(child, 'exit');
  let stdout = '', stderr = '';
  child.stdout.pipe(mirrors.stdout).on('data', d => { stdout += d; });
  child.stderr.pipe(mirrors.stderr).on('data', d => { stderr += d; });
  const [exitCode] = await exited; await Promise.all([finished(mirrors.stdout), finished(mirrors.stderr)]); await mirrors.close();
  assert.equal(await readFile(count, 'utf8'), '1'); assert.equal(exitCode, 7);
  assert.equal(stdout, 'original stdout\n'); assert.equal(stderr, 'original stderr\n');
  const output = await readFile(log, 'utf8'); assert.ok(output.includes(stdout)); assert.ok(output.includes(stderr));
});

test('monitoring failure preserves original output with no retry or relaunch', async () => {
  let warningCount = 0;
  const mirrors = await createOutputMirrors('/nonexistent-glm-monitor/log', () => warningCount++);
  let original = ''; mirrors.stdout.on('data', d => { original += d; }); mirrors.stderr.resume();
  mirrors.stdout.end('unchanged'); mirrors.stderr.end();
  await Promise.all([finished(mirrors.stdout), finished(mirrors.stderr)]); await mirrors.close();
  assert.equal(original, 'unchanged'); assert.equal(warningCount, 1);
});

test('runtime source exposes no generic execution, filesystem, network or GLM launching interface', async () => {
  const files = [];
  async function walk(dir) { for (const item of await readdir(dir, { withFileTypes: true })) { const path = join(dir, item.name); if (item.isDirectory()) await walk(path); else files.push(path); } }
  await walk(resolve('src'));
  for (const file of files) {
    const source = await readFile(file, 'utf8');
    assert.doesNotMatch(source, /(?:from\s*|import\s*\()['"](?:node:)?(?:http|https|net|tls|dns|dgram|http2)['"]/, file);
    assert.doesNotMatch(source, /\b(?:fetch|eval|Function|WebSocket)\s*\(|shell\s*:\s*true|child_process\.exec\s*\(/, file);
    assert.doesNotMatch(source, /current (?:window|session)|write text|do shell script/i, file);
    if (source.includes('node:child_process')) {
      assert.ok(file.endsWith('iterm-client.ts')); assert.match(source, /runner\('\/usr\/bin\/osascript'/);
    }
  }
  const skill = await readFile('skills/glm-agent-monitor/SKILL.md', 'utf8');
  for (const name of ['open-workspace', 'open-agent-pane', 'close-agent-pane', 'close-workspace']) assert.ok(skill.includes(name));
  assert.match(skill, /exactly once/i); assert.match(skill, /unavailable/i); assert.match(skill, /existing.*consumer/i);
});
