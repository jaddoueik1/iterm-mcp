import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, realpath, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const run = promisify(execFile);
test('published tarball runs from a clean npm installation and ships only its intended public files', { timeout: 120000 }, async t => {
  const base = await mkdtemp(join(await realpath(tmpdir()), 'glm-package-test-'));
  t.after(() => rm(base, { recursive: true, force: true }));
  const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
  const options = { cwd: resolve('.'), timeout: 60000, maxBuffer: 1024 * 1024 };
  const packed = JSON.parse((await run(npm, ['pack', '--json', '--ignore-scripts', '--pack-destination', base], options)).stdout)[0];
  const pkg = JSON.parse(await readFile('package.json', 'utf8'));
  assert.notEqual(pkg.private, true, 'package must be publishable');
  assert.equal(pkg.repository.url, 'git+https://github.com/jaddoueik1/iterm-mcp.git');
  const paths = packed.files.map(file => file.path);
  for (const path of ['dist/index.js', 'dist/watch.js', 'dist/logs/compact-output.js', 'dist/logs/log-viewer.js', 'dist/iterm/scripts/monitor.applescript', 'skills/glm-agent-monitor/SKILL.md', 'README.md', 'SECURITY.md', 'LICENSE', '.mcp.json.example']) {
    assert.ok(paths.includes(path), `Missing required distribution file ${path}`);
  }
  assert.ok(paths.every(path => /^(dist\/|skills\/|examples\/mirror-output\.mjs$|README\.md$|SECURITY\.md$|LICENSE$|package\.json$|\.mcp(?:\.local|\.npm)?\.json\.example$)/.test(path)), 'Only allowlisted public files are shipped');
  assert.ok(paths.every(path => !/^(?:logs|state)(\/|$)/.test(path) && !/(^|\/)(?:node_modules|\.git|\.npmrc)(\/|$)/.test(path) && !path.endsWith('.log')));
  assert.ok((packed.files.find(file => file.path === 'dist/index.js').mode & 0o111) !== 0, 'bin entry must be executable');
  assert.ok((packed.files.find(file => file.path === 'dist/watch.js').mode & 0o111) !== 0, 'watcher bin must be executable');
  assert.equal(pkg.scripts.postinstall, undefined); assert.equal(pkg.scripts.install, undefined);
  const prefix = join(base, 'installed');
  await run(npm, ['install', '--prefix', prefix, '--ignore-scripts', '--omit=dev', '--no-audit', '--no-fund', '--no-package-lock', join(base, packed.filename)], options);
  const installed = join(prefix, 'node_modules', pkg.name);
  await assert.rejects(stat(join(installed, 'src')));
  await assert.rejects(stat(join(installed, 'node_modules', 'typescript')));
  assert.ok((await readFile(join(installed, 'dist/iterm/scripts/monitor.applescript'), 'utf8')).includes('user.glm_monitor'));
  const source = JSON.stringify({ type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Bash', input: { description: 'Check example', command: 'first line\nHIDDEN_SCRIPT_BODY' } }] } }) + '\n';
  const log = join(base, 'example.log'); await writeFile(log, source);
  const watch = await run(join(prefix, 'node_modules/.bin/glm-watch'), ['-n', log], { ...options, env: { PATH: `${dirname(process.execPath)}:/usr/bin:/bin`, HOME: base } });
  assert.match(watch.stdout, /Check example/); assert.equal(watch.stdout.includes('HIDDEN_SCRIPT_BODY'), false);
  assert.equal(await readFile(log, 'utf8'), source);
  const client = new Client({ name: 'installed-package-test', version: '1.0.0' });
  const bin = join(prefix, 'node_modules', '.bin', 'glm-agent-monitor-mcp');
  const transport = new StdioClientTransport({
    command: bin, args: [], cwd: base, stderr: 'pipe',
    env: { PATH: `${dirname(process.execPath)}:/usr/bin:/bin`, HOME: base, GLM_MONITOR_DATA_DIR: join(base, 'monitor') },
  });
  let stderr = ''; transport.stderr?.on('data', chunk => { stderr += chunk; });
  t.after(() => client.close());
  await client.connect(transport);
  assert.equal(client.getServerVersion().version, pkg.version, 'MCP identity matches the installed package version');
  assert.equal((await client.listTools()).tools.length, 5);
  const list = await client.callTool({ name: 'list-agent-panes', arguments: {} });
  assert.deepEqual(JSON.parse(list.content[0].text), { workspaces: [] });
  assert.equal(stderr, '');
  assert.ok((await readdir(join(base, 'monitor', 'state'))).length === 1);
});
