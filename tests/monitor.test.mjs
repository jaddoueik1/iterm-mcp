import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, realpath, rm, stat, writeFile, utimes } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { readConfig } from '../dist/config.js';
import { LogManager } from '../dist/logs/log-manager.js';
import { Monitor } from '../dist/monitor.js';
import { FakeIterm } from './fake-iterm.mjs';

async function setup(t, options = {}) {
  const base = await mkdtemp(join(await realpath(tmpdir()), 'glm-monitor-registry-'));
  const config = { ...readConfig({}), dataDir: join(base, 'monitor'), ...options };
  const logs = await LogManager.create(config.dataDir), iterm = new FakeIterm();
  const monitor = new Monitor(config, logs, iterm);
  t.after(async () => { iterm.fail = undefined; await monitor.shutdown(); await rm(base, { recursive: true, force: true }); });
  return { monitor, iterm, logs, config };
}
const agent = (workspaceId, agentId, extra = {}) => ({ workspaceId, agentId, agentName: `Agent ${agentId}`, splitDirection: 'auto', ...extra });
const end = (workspaceId, agentId, extra = {}) => ({ workspaceId, agentId, status: 'completed', delayMs: 0, ...extra });

test('workspace gets dedicated actual IDs and explicit reuse; first agent reuses placeholder', async t => {
  const { monitor, iterm } = await setup(t);
  const w = await monitor.openWorkspace({ workspaceName: 'Build' });
  assert.match(w.workspaceId, /^[0-9a-f-]{36}$/);
  assert.equal(w.windowId, '100');
  const reused = await monitor.openWorkspace({ reuseWorkspaceId: w.workspaceId });
  assert.equal(reused.workspaceId, w.workspaceId);
  assert.equal(iterm.calls.filter(x => x === 'openWindow').length, 1);
  const p = await monitor.openAgent(agent(w.workspaceId, 'one'));
  assert.equal(iterm.calls.includes('split'), false);
  assert.equal(p.splitDirection, 'none');
  assert.ok((await stat(p.logFilePath)).isFile());
  const list = await monitor.list();
  assert.equal(list.workspaces[0].agents[0].sessionId, p.sessionId);
  assert.equal(JSON.stringify(list).includes('owner'), false);
});

test('four concurrent opens are serialized, have unique sessions, and produce 2x2 layout', async t => {
  const { monitor, iterm } = await setup(t);
  const w = await monitor.openWorkspace({});
  const panes = await Promise.all(['one', 'two', 'three', 'four'].map(id => monitor.openAgent(agent(w.workspaceId, id))));
  assert.deepEqual(panes.map(p => p.splitDirection), ['none', 'vertical', 'horizontal', 'horizontal']);
  assert.equal(new Set(panes.map(p => p.sessionId)).size, 4);
  assert.equal(iterm.peakBusy, 1);
  const list = await monitor.list();
  assert.equal(list.workspaces[0].agents.length, 4);
  assert.ok(iterm.windows.get(w.windowId).every(x => x.columns === 80 && x.rows === 24));
});

test('pane capacity spills to another owned window and explicit parents/directions work', async t => {
  const { monitor, iterm } = await setup(t, { maxPanesPerWindow: 2 });
  const w = await monitor.openWorkspace({});
  await monitor.openAgent(agent(w.workspaceId, 'a'));
  assert.equal((await monitor.openAgent(agent(w.workspaceId, 'b', { splitDirection: 'horizontal', parentAgentId: 'a' }))).splitDirection, 'horizontal');
  await monitor.openAgent(agent(w.workspaceId, 'c'));
  assert.equal(iterm.windows.size, 2);
  await assert.rejects(monitor.openAgent(agent(w.workspaceId, 'd', { parentAgentId: 'a' })), /limit|capacity|suitable/i);
});

test('duplicate identities never reuse/truncate a log, invalid IDs and unknown parents fail', async t => {
  const { monitor } = await setup(t);
  const w = await monitor.openWorkspace({});
  const p = await monitor.openAgent(agent(w.workspaceId, 'a')); await writeFile(p.logFilePath, 'keep');
  await assert.rejects(monitor.openAgent(agent(w.workspaceId, 'a')), /duplicate/i);
  await assert.rejects(monitor.openAgent(agent('../../', 'a')));
  await assert.rejects(monitor.openAgent(agent(randomUUID(), 'a')));
  await assert.rejects(monitor.openAgent(agent(w.workspaceId, 'b', { parentAgentId: 'unknown' })));
  assert.equal((await stat(p.logFilePath)).size, 4);
});

test('concurrent close requests are idempotent; last agent closes its workspace', async t => {
  const { monitor, iterm } = await setup(t);
  const w = await monitor.openWorkspace({});
  const p = await monitor.openAgent(agent(w.workspaceId, 'a'));
  await monitor.openAgent(agent(w.workspaceId, 'b'));
  await Promise.all([monitor.closeAgent(end(w.workspaceId, 'a')), monitor.closeAgent(end(w.workspaceId, 'a')), monitor.closeAgent(end(w.workspaceId, 'b'))]);
  assert.equal(iterm.windows.size, 0);
  assert.equal((await monitor.list()).workspaces.length, 0);
  assert.ok(await stat(p.logFilePath));
  assert.equal((await monitor.closeWorkspace({ workspaceId: w.workspaceId })).status, 'already_closed');
});

test('concurrent open and close keep surviving agent registered', async t => {
  const { monitor } = await setup(t);
  const w = await monitor.openWorkspace({}); await monitor.openAgent(agent(w.workspaceId, 'a'));
  await Promise.all([monitor.openAgent(agent(w.workspaceId, 'b')), monitor.closeAgent(end(w.workspaceId, 'a'))]);
  assert.deepEqual((await monitor.list()).workspaces[0].agents.map(a => a.agentId), ['b']);
});

test('manual pane/window closure is reconciled without exposing unrelated contents or deleting active logs', async t => {
  const { monitor, iterm, logs } = await setup(t);
  const w = await monitor.openWorkspace({}); const p = await monitor.openAgent(agent(w.workspaceId, 'a'));
  await writeFile(p.logFilePath, 'live'); const old = new Date(Date.now() - 8 * 86400000); await utimes(p.logFilePath, old, old);
  iterm.windows.delete(w.windowId);
  assert.equal((await monitor.list()).workspaces[0].agents[0].status, 'missing');
  await logs.cleanup(7, 1024); assert.ok(await stat(p.logFilePath));
  await monitor.closeAgent(end(w.workspaceId, 'a'));
  assert.equal((await monitor.list()).workspaces.length, 0);
});

test('ownership mismatch blocks closure and unrelated sessions prevent whole-window closure', async t => {
  const { monitor, iterm } = await setup(t);
  const w = await monitor.openWorkspace({}); const p = await monitor.openAgent(agent(w.workspaceId, 'a'));
  const sessions = iterm.windows.get(w.windowId); sessions[0].owner = 'unrelated';
  await assert.rejects(monitor.closeAgent(end(w.workspaceId, 'a')), /ownership/i);
  assert.equal(iterm.windows.get(w.windowId)[0].sessionId, p.sessionId);
  sessions[0].owner = `${'unrelated'}`;
  await assert.rejects(monitor.closeWorkspace({ workspaceId: w.workspaceId }));
  assert.equal(iterm.windows.size, 1);
});

test('manually added unrelated session remains untouched during workspace close', async t => {
  const { monitor, iterm } = await setup(t);
  const w = await monitor.openWorkspace({}); await monitor.openAgent(agent(w.workspaceId, 'a'));
  iterm.windows.get(w.windowId).push({ sessionId: 'user-session', owner: '', columns: 80, rows: 24 });
  await assert.rejects(monitor.closeWorkspace({ workspaceId: w.workspaceId }), /unrelated|unmanaged/i);
  assert.ok(iterm.windows.get(w.windowId).some(x => x.sessionId === 'user-session'));
});

test('AppleScript failures roll back unpublished panes, retain retryable closes and enforce limits', async t => {
  const { monitor, iterm } = await setup(t, { maxWorkspaces: 1, maxPanesPerWindow: 1, maxWindowsPerWorkspace: 1 });
  iterm.fail = 'openWindow'; await assert.rejects(monitor.openWorkspace({}));
  iterm.fail = undefined; const w = await monitor.openWorkspace({});
  await assert.rejects(monitor.openWorkspace({}), /limit/i);
  await monitor.openAgent(agent(w.workspaceId, 'a'));
  await assert.rejects(monitor.openAgent(agent(w.workspaceId, 'b')), /limit|capacity/i);
  iterm.fail = 'closePane'; await assert.rejects(monitor.closeAgent(end(w.workspaceId, 'a')));
  iterm.fail = undefined; await monitor.closeAgent(end(w.workspaceId, 'a'));
  assert.equal((await monitor.list()).workspaces.length, 0);
});

test('shutdown cancels delayed close, drains work, closes managed sessions and prevents new opens', async t => {
  const { monitor, iterm } = await setup(t);
  const w = await monitor.openWorkspace({}); await monitor.openAgent(agent(w.workspaceId, 'a'));
  const pending = monitor.closeAgent(end(w.workspaceId, 'a', { delayMs: 30000 }));
  const start = Date.now(); await monitor.shutdown(); await pending;
  assert.ok(Date.now() - start < 2000);
  assert.equal(iterm.windows.size, 0);
  await assert.rejects(monitor.openWorkspace({}), /shut/i);
});

test('small panes spill into another dedicated window and total agent registrations are bounded', async t => {
  const { monitor, iterm } = await setup(t, { minColumns: 100, minRows: 30, maxTotalAgents: 2 });
  const w = await monitor.openWorkspace({}); await monitor.openAgent(agent(w.workspaceId, 'a'));
  await monitor.openAgent(agent(w.workspaceId, 'b'));
  assert.equal(iterm.windows.size, 2);
  await assert.rejects(monitor.openAgent(agent(w.workspaceId, 'c')), /limit/i);
});

test('a manually closed pane is removed from layout without closing another agent', async t => {
  const { monitor, iterm } = await setup(t);
  const w = await monitor.openWorkspace({}); const a = await monitor.openAgent(agent(w.workspaceId, 'a'));
  const b = await monitor.openAgent(agent(w.workspaceId, 'b'));
  const sessions = iterm.windows.get(w.windowId); sessions.splice(sessions.findIndex(p => p.sessionId === a.sessionId), 1);
  const list = await monitor.list();
  assert.equal(list.workspaces[0].agents.find(p => p.agentId === 'a').status, 'missing');
  await monitor.closeAgent(end(w.workspaceId, 'a'));
  assert.equal(iterm.windows.get(w.windowId)[0].sessionId, b.sessionId);
});

test('split failures do not publish an agent and can be followed by a different registration', async t => {
  const { monitor, iterm } = await setup(t);
  const w = await monitor.openWorkspace({}); await monitor.openAgent(agent(w.workspaceId, 'a'));
  iterm.fail = 'split'; await assert.rejects(monitor.openAgent(agent(w.workspaceId, 'b')));
  iterm.fail = undefined;
  assert.deepEqual((await monitor.list()).workspaces[0].agents.map(p => p.agentId), ['a']);
  await monitor.openAgent(agent(w.workspaceId, 'c'));
  assert.equal((await monitor.list()).workspaces[0].agents.length, 2);
});

test('whole workspace closure preserves active logs until later independent completion reports', async t => {
  const { monitor, logs } = await setup(t);
  const w = await monitor.openWorkspace({}), p = await monitor.openAgent(agent(w.workspaceId, 'a'));
  const old = new Date(Date.now() - 8 * 86400000); await utimes(p.logFilePath, old, old);
  await monitor.closeWorkspace({ workspaceId: w.workspaceId });
  await logs.cleanup(7, 1024); assert.ok(await stat(p.logFilePath));
  await monitor.closeAgent(end(w.workspaceId, 'a'));
  await logs.cleanup(7, 1024); await assert.rejects(stat(p.logFilePath));
});

test('request floods fail at a bounded queue instead of accumulating unbounded native work', async t => {
  const { monitor } = await setup(t);
  const results = await Promise.allSettled(Array.from({ length: 300 }, () => monitor.list()));
  assert.ok(results.some(x => x.status === 'rejected' && /queue|capacity/i.test(x.reason.message)));
  assert.ok(results.some(x => x.status === 'fulfilled'));
});

test('initial windows below configured minimums fail safely and close only their own placeholder', async t => {
  const { monitor, iterm } = await setup(t, { minColumns: 200, minRows: 100 });
  await assert.rejects(monitor.openWorkspace({}), /minimum|small/i);
  assert.equal(iterm.windows.size, 0);
});

test('a manually shrunken waiting pane cannot bypass minimums', async t => {
  const { monitor, iterm } = await setup(t, { maxWindowsPerWorkspace: 1 });
  const w = await monitor.openWorkspace({});
  iterm.windows.get(w.windowId)[0].columns = 10;
  iterm.windows.get(w.windowId)[0].rows = 3;
  await assert.rejects(monitor.openAgent(agent(w.workspaceId, 'a')), /capacity|minimum|small/i);
  assert.equal((await monitor.list()).workspaces[0].agents.length, 0);
});
