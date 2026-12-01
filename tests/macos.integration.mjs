import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, realpath, rm, appendFile, stat } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { tmpdir, homedir } from 'node:os';
import { randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { readConfig } from '../dist/config.js';
import { LogManager } from '../dist/logs/log-manager.js';
import { Monitor } from '../dist/monitor.js';
import { ItermClient, runAppleScript } from '../dist/iterm/iterm-client.js';

const enabled = process.platform === 'darwin' && process.env.GLM_MONITOR_MACOS_TESTS === '1';
test('native iTerm2 dedicated test windows: four live viewers, 2x2 geometry, overrides, spillover and exact closure', { skip: !enabled, timeout: 60000 }, async t => {
  const base = await mkdtemp(join(await realpath(tmpdir()), 'glm-native-test-'));
  const config = { ...readConfig({}), dataDir: join(base, 'monitor') };
  const logs = await LogManager.create(config.dataDir), iterm = new ItermClient(config.appleScriptTimeoutMs, async (action, args) => {
    const response = await runAppleScript(action, args, config.appleScriptTimeoutMs, (executable, argv, options, callback) => execFile(executable, argv, options, (error, stdout, stderr) => {
      if (error) t.diagnostic(`Dedicated test AppleScript ${action} failure: ${stderr.slice(0, 1200)}`);
      callback(error, stdout, stderr);
    }));
    if (action === 'open') t.diagnostic(`Dedicated test window metadata: ${JSON.stringify(response)}`);
    return response;
  });
  const monitor = new Monitor(config, logs, iterm);
  t.after(async () => { await monitor.shutdown(); await rm(base, { recursive: true, force: true }); });
  async function expectClosed(windowId) {
    const deadline = Date.now() + 4000;
    let snapshot = await iterm.snapshot(windowId);
    while (snapshot !== null && Date.now() < deadline) { await new Promise(r => setTimeout(r, 100)); snapshot = await iterm.snapshot(windowId); }
    assert.equal(snapshot, null, 'Dedicated window disappears after native closure animation');
  }
  const w = await monitor.openWorkspace({ workspaceName: `GLM integration test ${randomUUID()}` });
  const initial = await iterm.snapshot(w.windowId); assert.equal(initial.length, 1);
  const panes = [];
  const injectionTarget = join(base, 'must-not-exist');
  for (let i = 1; i <= 4; i++) panes.push(await monitor.openAgent({ workspaceId: w.workspaceId, agentId: `test-${i}`, agentName: `Test agent ${i}`, taskDescription: `Display data only: $(touch '${injectionTarget}') \" & quit` }));
  assert.equal(panes[0].sessionId, initial[0].sessionId);
  assert.deepEqual(panes.map(p => p.splitDirection), ['none', 'vertical', 'horizontal', 'horizontal']);
  const sessions = await iterm.snapshot(w.windowId); assert.equal(sessions.length, 4);
  assert.ok(Math.max(...sessions.map(s => s.columns)) - Math.min(...sessions.map(s => s.columns)) <= 2, 'Columns form two balanced halves');
  assert.ok(Math.max(...sessions.map(s => s.rows)) - Math.min(...sessions.map(s => s.rows)) <= 2, 'Rows form two balanced halves');
  for (let i = 0; i < panes.length; i++) await appendFile(panes[i].logFilePath, `\u001b[32mMONITOR_NATIVE_TEST_${i}\u001b[0m\n${JSON.stringify({ level: 'info', message: `MONITOR_JSON_TEST_${i}` })}\n`);
  // Read only the four just-created exact UUID-owned sessions, never other windows.
  const run = promisify(execFile);
  for (let i = 0; i < panes.length; i++) {
    const session = sessions.find(s => s.sessionId === panes[i].sessionId);
    let observed = false;
    const deadline = Date.now() + 8000;
    while (!observed && Date.now() < deadline) {
      const { stdout } = await run('/usr/bin/osascript', [resolve('tests/native-observe.applescript'), w.windowId, session.sessionId, session.owner], {
        timeout: 3000, maxBuffer: 65536, env: { HOME: homedir(), PATH: '/usr/bin:/bin', LANG: 'en_US.UTF-8' },
      });
      observed = stdout.includes(`MONITOR_NATIVE_TEST_${i}`) && stdout.includes(`Test agent ${i + 1}`) && stdout.includes(`MONITOR_JSON_TEST_${i}`) && stdout.includes('INFO') && !stdout.includes('"level":"info"');
      if (!observed) await new Promise(r => setTimeout(r, 100));
    }
    assert.ok(observed, 'Dedicated viewer displayed its own header and live log');
  }
  await assert.rejects(stat(injectionTarget));
  await monitor.openAgent({ workspaceId: w.workspaceId, agentId: 'test-5', agentName: 'Overflow window test' });
  const activeWindows = (await monitor.list()).workspaces[0].windows.filter(x => x.status === 'active');
  assert.equal(activeWindows.length, 2);
  for (let i = 1; i <= 5; i++) await monitor.closeAgent({ workspaceId: w.workspaceId, agentId: `test-${i}`, status: 'completed', exitCode: 0 });
  for (const window of activeWindows) await expectClosed(window.windowId);
  assert.equal((await monitor.list()).workspaces.length, 0);

  const next = await monitor.openWorkspace({ workspaceName: 'GLM test explicit split directions' });
  await monitor.openAgent({ workspaceId: next.workspaceId, agentId: 'a', agentName: 'A' });
  assert.equal((await monitor.openAgent({ workspaceId: next.workspaceId, agentId: 'b', agentName: 'B', splitDirection: 'horizontal', parentAgentId: 'a' })).splitDirection, 'horizontal');
  assert.equal((await monitor.openAgent({ workspaceId: next.workspaceId, agentId: 'c', agentName: 'C', splitDirection: 'vertical', parentAgentId: 'a' })).splitDirection, 'vertical');
  await monitor.closeWorkspace({ workspaceId: next.workspaceId });
  await expectClosed(next.windowId);
});
