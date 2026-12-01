import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

test('real stdio tools expose exactly the monitoring contract, handle four agents and never communicate on network', async t => {
  const base = await mkdtemp(join(await realpath(tmpdir()), 'glm-stdio-'));
  t.after(() => rm(base, { recursive: true, force: true }));
  const client = new Client({ name: 'monitor-test', version: '1.0.0' });
  const transport = new StdioClientTransport({
    command: process.execPath, args: ['--require', resolve('tests/network-guard.cjs'), resolve('tests/stdio-fixture.mjs'), join(base, 'monitor')],
    env: { PATH: '/usr/bin:/bin', HOME: base }, stderr: 'pipe',
  });
  let stderr = ''; transport.stderr?.on('data', d => { stderr += d.toString(); });
  t.after(() => client.close()); await client.connect(transport);
  const tools = await client.listTools();
  assert.deepEqual(tools.tools.map(x => x.name).sort(), ['close-agent-pane', 'close-workspace', 'list-agent-panes', 'open-agent-pane', 'open-workspace']);
  assert.ok(tools.tools.every(x => x.annotations.openWorldHint === false));
  assert.ok(tools.tools.every(x => x.inputSchema.additionalProperties === false));
  const call = async (name, args) => {
    const result = await client.callTool({ name, arguments: args });
    assert.equal(result.isError, undefined, JSON.stringify(result));
    return JSON.parse(result.content[0].text);
  };
  const w = await call('open-workspace', { workspaceName: 'stdio test' });
  const panes = await Promise.all(['a', 'b', 'c', 'd'].map(agentId => call('open-agent-pane', { workspaceId: w.workspaceId, agentId, agentName: agentId })));
  assert.deepEqual(panes.map(x => x.splitDirection), ['none', 'vertical', 'horizontal', 'horizontal']);
  await writeFile(panes[0].logFilePath, 'SECRET LOG CONTENT');
  const list = await call('list-agent-panes', {});
  assert.equal(list.workspaces[0].agents.length, 4);
  assert.equal(JSON.stringify(list).includes('SECRET LOG CONTENT'), false);
  const injected = await client.callTool({ name: 'open-agent-pane', arguments: { workspaceId: w.workspaceId, agentId: 'evil', agentName: 'evil', command: 'curl https://example.com' } });
  assert.equal(injected.isError, true);
  const invalid = await client.callTool({ name: 'close-workspace', arguments: { workspaceId: '../../' } }); assert.equal(invalid.isError, true);
  for (const agentId of ['a', 'b', 'c', 'd']) await call('close-agent-pane', { workspaceId: w.workspaceId, agentId, status: 'completed', exitCode: 0 });
  assert.equal((await call('list-agent-panes', {})).workspaces.length, 0);
  assert.equal(stderr, '');
});

test('production entrypoint exits gracefully on EOF and SIGTERM without starting iTerm2 or networking', async t => {
  const base = await mkdtemp(join(await realpath(tmpdir()), 'glm-shutdown-'));
  t.after(() => rm(base, { recursive: true, force: true }));
  for (const mode of ['eof', 'signal']) {
    const child = spawn(process.execPath, ['--require', resolve('tests/network-guard.cjs'), resolve('dist/index.js')], {
      env: { HOME: base, PATH: '/usr/bin:/bin', GLM_MONITOR_DATA_DIR: join(base, mode) }, stdio: ['pipe', 'pipe', 'pipe'],
    });
    t.after(() => { if (child.exitCode === null) child.kill('SIGKILL'); });
    let stdout = '', stderr = ''; child.stdout.on('data', d => { stdout += d; }); child.stderr.on('data', d => { stderr += d; });
    const exit = once(child, 'exit');
    if (mode === 'eof') child.stdin.end();
    else {
      // Wait for the protocol response, not an assumed startup duration under CPU load.
      await new Promise((ready, fail) => {
        const timer = setTimeout(() => fail(new Error('Server did not initialize')), 10000);
        const inspect = () => {
          if (stdout.includes('"id":1')) { clearTimeout(timer); child.stdout.off('data', inspect); ready(); }
        };
        child.stdout.on('data', inspect);
        child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'shutdown-readiness-test', version: '1.0.0' } } }) + '\n');
      });
      child.kill('SIGTERM');
    }
    const [code, signal] = await exit;
    assert.equal(code, 0, stderr); assert.equal(signal, null);
    if (mode === 'eof') assert.equal(stdout, '');
    else assert.ok(JSON.parse(stdout.trim()).result.serverInfo);
  }
});
