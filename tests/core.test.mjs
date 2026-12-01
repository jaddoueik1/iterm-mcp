import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, realpath, chmod, symlink, stat, writeFile, utimes, readFile, rm, link, unlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { schemas } from '../dist/security/input-validation.js';
import { Layout } from '../dist/iterm/layout-manager.js';
import { LogManager } from '../dist/logs/log-manager.js';
import { AnsiFilter } from '../dist/logs/ansi-filter.js';
import { readConfig } from '../dist/config.js';
import { safeFile } from '../dist/security/path-validation.js';

export async function temporary(t) {
  const base = await mkdtemp(join(await realpath(tmpdir()), 'glm-monitor-test-'));
  t.after(() => rm(base, { recursive: true, force: true }));
  return base;
}

test('strict schemas reject paths, unknown execution parameters, invalid UUIDs and control characters', () => {
  const valid = { workspaceId: randomUUID(), agentId: 'agent_1-A', agentName: 'Builder', splitDirection: 'auto' };
  assert.equal(schemas.openAgent.parse(valid).agentId, valid.agentId);
  for (const agentId of ['../escape', 'a/b', 'x.log', '-bad', 'a;id', 'a\n', 'a'.repeat(65)]) {
    assert.throws(() => schemas.openAgent.parse({ ...valid, agentId }));
  }
  for (const extra of [{ command: 'id' }, { logFilePath: '/etc/passwd' }, { script: 'quit' }]) {
    assert.throws(() => schemas.openAgent.parse({ ...valid, ...extra }));
  }
  for (const agentName of ['x\u001b]52;c;x\u0007', 'x\nquit', '\u202eevil']) {
    assert.throws(() => schemas.openAgent.parse({ ...valid, agentName }));
  }
  assert.throws(() => schemas.openAgent.parse({ ...valid, workspaceId: '../../' }));
  assert.throws(() => schemas.closeAgent.parse({ workspaceId: valid.workspaceId, agentId: valid.agentId, status: 'completed', delayMs: 30001 }));
  // Shell/AppleScript punctuation is ordinary display data, never code.
  assert.equal(schemas.openAgent.parse({ ...valid, agentName: '$(touch /tmp/no); " & quit' }).agentName, '$(touch /tmp/no); " & quit');
});

test('automatic split tree produces the requested progression and stays balanced', () => {
  const layout = new Layout('p1');
  let plan = layout.plan('auto');
  assert.deepEqual(plan, { parentPaneId: 'p1', direction: 'vertical' });
  layout.split(plan.parentPaneId, 'p2', plan.direction);
  plan = layout.plan('auto');
  assert.deepEqual(plan, { parentPaneId: 'p1', direction: 'horizontal' });
  layout.split(plan.parentPaneId, 'p3', plan.direction);
  plan = layout.plan('auto');
  assert.deepEqual(plan, { parentPaneId: 'p2', direction: 'horizontal' });
  layout.split(plan.parentPaneId, 'p4', plan.direction);
  assert.deepEqual(layout.leaves().map(x => x.width * x.height), [0.25, 0.25, 0.25, 0.25]);
  for (let i = 5; i <= 16; i++) { const p = layout.plan('auto'); layout.split(p.parentPaneId, `p${i}`, p.direction); }
  assert.equal(new Set(layout.leaves().map(x => x.width * x.height)).size, 1);
  layout.remove('p3');
  assert.equal(layout.leaves().length, 15);
  assert.equal(layout.leaves().some(x => x.paneId === 'p3'), false);
});

test('explicit split directions and parent selection are deterministic', () => {
  const layout = new Layout('a');
  layout.split('a', 'b', 'vertical');
  assert.deepEqual(layout.plan('horizontal', 'b'), { parentPaneId: 'b', direction: 'horizontal' });
  assert.deepEqual(layout.plan('vertical', 'a'), { parentPaneId: 'a', direction: 'vertical' });
  assert.throws(() => layout.plan('auto', 'unrelated'));
});

test('configuration is bounded and reads only documented keys', () => {
  const c = readConfig({ SECRET_API_KEY: 'secret' });
  assert.equal(c.retentionDays, 7);
  assert.equal(c.maxPanesPerWindow, 4);
  assert.equal(c.maxWorkspaces, 8);
  assert.equal(JSON.stringify(c).includes('secret'), false);
  assert.throws(() => readConfig({ GLM_MONITOR_MAX_PANES_PER_WINDOW: '0' }));
  assert.throws(() => readConfig({ GLM_MONITOR_MAX_DISK_BYTES: 'NaN' }));
});

test('logs and control files are private and exclusive, with no traversal or symlink escapes', async t => {
  const base = await temporary(t);
  const logs = await LogManager.create(join(base, 'monitor'));
  t.after(() => logs.dispose());
  const workspace = randomUUID();
  const path = await logs.createLog(workspace, 'agent-1');
  assert.equal((await stat(path)).mode & 0o777, 0o600);
  assert.equal((await stat(join(base, 'monitor', 'logs', workspace))).mode & 0o777, 0o700);
  await assert.rejects(logs.createLog(workspace, '../escape'));
  await assert.rejects(logs.createLog(workspace, 'agent-1'));
  const outside = join(base, 'outside');
  await writeFile(outside, 'secret', { mode: 0o600 });
  await symlink(outside, join(base, 'monitor', 'logs', workspace, 'evil.log'));
  await assert.rejects(logs.createLog(workspace, 'evil'));
  await symlink(join(base, 'monitor'), join(base, 'linked'));
  await assert.rejects(LogManager.create(join(base, 'linked')));
  await chmod(join(base, 'monitor', 'logs'), 0o777);
  await assert.rejects(logs.createLog(randomUUID(), 'unsafe'));
  assert.equal(await readFile(outside, 'utf8'), 'secret');
});

test('retention removes expired inactive logs and protects live logs across instances', async t => {
  const base = await temporary(t);
  const root = join(base, 'monitor');
  const a = await LogManager.create(root), b = await LogManager.create(root);
  t.after(() => a.dispose()); t.after(() => b.dispose());
  const workspace = randomUUID();
  const expired = await a.createLog(workspace, 'expired');
  const active = await a.createLog(workspace, 'active');
  await a.releaseLog(workspace, 'expired');
  const old = new Date(Date.now() - 8 * 86400000);
  await utimes(expired, old, old); await utimes(active, old, old);
  await b.cleanup(7, 1024);
  await assert.rejects(stat(expired));
  assert.equal((await stat(active)).isFile(), true);
  await writeFile(active, 'x'.repeat(2048));
  await assert.rejects(b.ensureCapacity(7, 1024), /disk/i);
  await a.releaseLog(workspace, 'active');
  await b.cleanup(7, 1024);
  await assert.rejects(stat(active));
});

test('ANSI filter preserves colors across chunks and discards dangerous controls with bounded state', () => {
  const f = new AnsiFilter();
  assert.equal(f.push('hi\u001b[3'), 'hi');
  assert.equal(f.push('1mred\u001b[0m\n'), '\u001b[31mred\u001b[0m\n');
  assert.equal(f.push('\u001b]52;c;SECRET\u0007ok\u001b[2J!'), 'ok!');
  assert.equal(f.push('\u001bP' + 'x'.repeat(100000) + '\u001b\\done'), 'done');
  assert.equal(f.push('\u0000\u0007\r\t'), '\r\t');
});

test('hard links and symlinked workspace directories are rejected without touching foreign files', async t => {
  const base = await temporary(t), root = join(base, 'monitor');
  const logs = await LogManager.create(root); t.after(() => logs.dispose());
  const outside = join(base, 'outside'); await writeFile(outside, 'untouched', { mode: 0o600 });
  const linked = join(base, 'hardlink'); await link(outside, linked);
  await assert.rejects(safeFile(linked), /unsafe/i);
  await unlink(linked);
  const workspaceId = randomUUID(); await symlink(base, join(root, 'logs', workspaceId));
  await assert.rejects(logs.createLog(workspaceId, 'a'));
  assert.equal(await readFile(outside, 'utf8'), 'untouched');
});

test('disposing a monitor retains orphan log protection because the external writer may still run', async t => {
  const base = await temporary(t), root = join(base, 'monitor');
  const logs = await LogManager.create(root), workspaceId = randomUUID();
  const path = await logs.createLog(workspaceId, 'still-running');
  const old = new Date(Date.now() - 100 * 86400000); await utimes(path, old, old); await logs.dispose();
  const next = await LogManager.create(root); t.after(() => next.dispose());
  await next.cleanup(7, 1024);
  assert.ok(await stat(path));
});

test('concurrent retention cleanup is idempotent across monitor instances', async t => {
  const base = await temporary(t), root = join(base, 'monitor');
  const a = await LogManager.create(root), b = await LogManager.create(root);
  t.after(() => a.dispose()); t.after(() => b.dispose());
  const workspaceId = randomUUID(), old = new Date(Date.now() - 8 * 86400000);
  for (let i = 0; i < 20; i++) {
    const path = await a.createLog(workspaceId, `expired-${i}`);
    await a.releaseLog(workspaceId, `expired-${i}`); await utimes(path, old, old);
  }
  const active = await a.createLog(workspaceId, 'active'); await utimes(active, old, old);
  const results = await Promise.allSettled([a.cleanup(7, 1024), b.cleanup(7, 1024)]);
  assert.ok(results.every(x => x.status === 'fulfilled'), results.filter(x => x.status === 'rejected').map(x => x.reason.message).join('\n'));
  assert.ok(await stat(active));
});
