import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { ItermClient, runAppleScript, viewerCommand } from '../dist/iterm/iterm-client.js';

const owner = `${randomUUID()}:${randomUUID()}:${randomUUID()}`;
const sessionId = randomUUID();
test('fixed AppleScript receives arguments, never generated source or user commands', async () => {
  const calls = [];
  const client = new ItermClient(100, async (action, args) => { calls.push({ action, args }); return `123\t${sessionId}\t160\t48`; });
  const command = client.command('/private/tmp/monitor', ...owner.split(':'));
  const created = await client.openWindow(owner, command);
  assert.equal(created.windowId, '123');
  assert.equal(created.sessionId, sessionId);
  assert.equal(calls[0].action, 'open');
  assert.equal(calls[0].args[0], owner);
  assert.match(command, /^\/usr\/bin\/env -i /);
  assert.doesNotMatch(command, /write text|API_KEY|TOKEN=|GLM_API|curl/);
  const split = new ItermClient(100, async (action, args) => {
    assert.equal(action, 'split'); assert.deepEqual(args.slice(0, 5), ['123', sessionId, owner, owner, 'horizontal']);
    return `123\t${randomUUID()}\t80\t24`;
  });
  await split.split({ windowId: '123', sessionId, owner }, owner, 'horizontal', command);
});

test('generated paths are quoted, control chars and invalid IDs fail before AppleScript', async () => {
  const command = viewerCommand('/private/tmp/a\'b;$(touch evil)', ...owner.split(':'));
  assert.match(command, /'"'"'/);
  const client = new ItermClient(100, async () => { assert.fail('must not execute'); });
  await assert.rejects(client.closePane({ windowId: '123;quit', sessionId, owner }));
  await assert.rejects(client.closePane({ windowId: '123', sessionId: '\nquit', owner }));
  await assert.rejects(client.closePane({ windowId: '123', sessionId, owner: 'unrelated' }));
  assert.throws(() => viewerCommand('/tmp/a\nquit', ...owner.split(':')));
});

test('AppleScript runner has absolute executable, minimal environment, timeout and bounded output', async () => {
  let call;
  await runAppleScript('snapshot', ['123'], 456, (executable, args, options, callback) => {
    call = { executable, args, options }; callback(null, 'missing\n', 'ignored secret'); return {};
  });
  assert.equal(call.executable, '/usr/bin/osascript');
  assert.ok(call.args[0].endsWith('/iterm/scripts/monitor.applescript'));
  assert.deepEqual(call.args.slice(1), ['snapshot', '123']);
  assert.equal(call.options.shell, false);
  assert.equal(call.options.timeout, 456);
  assert.equal(call.options.killSignal, 'SIGKILL');
  assert.equal(call.options.maxBuffer, 65536);
  assert.deepEqual(Object.keys(call.options.env).sort(), ['HOME', 'LANG', 'PATH']);
});

test('AppleScript timeout and failures return safe errors without leaking stderr or argv', async () => {
  for (const error of [Object.assign(new Error('secret data'), { killed: true }), Object.assign(new Error('secret data'), { code: 1 })]) {
    await assert.rejects(runAppleScript('snapshot', ['123'], 100, (exe, args, options, callback) => { callback(error, 'private', 'private'); return {}; }), e => !e.message.includes('secret') && !e.message.includes('private') && /timeout|failed/i.test(e.message));
  }
  const c = new ItermClient(100, async () => 'invalid response');
  await assert.rejects(c.openWindow(owner, 'trusted'), /response/i);
});

test('snapshot returns only IDs, ownership and dimensions, with no terminal contents', async () => {
  const c = new ItermClient(100, async () => `${sessionId}\t${owner}\t80\t24\n`);
  assert.deepEqual(await c.snapshot('123'), [{ sessionId, owner, columns: 80, rows: 24 }]);
  const absent = new ItermClient(100, async () => 'missing'); assert.equal(await absent.snapshot('123'), null);
});

test('snapshot retries transient native session-list changes but never retries mutations', async () => {
  let calls = 0;
  const c = new ItermClient(100, async action => {
    assert.equal(action, 'snapshot'); calls++;
    return calls < 3 ? 'changing' : `${sessionId}\t${owner}\t80\t24`;
  });
  assert.equal((await c.snapshot('123'))[0].sessionId, sessionId);
  assert.equal(calls, 3);
});
