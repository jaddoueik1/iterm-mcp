import test from 'node:test';
import assert from 'node:assert/strict';
import { LogFormatter, maxRecordCharacters } from '../dist/logs/log-formatter.js';
import { summarizeTool } from '../dist/logs/compact-output.js';
const plain = value => value.replace(/\u001b\[[0-9;:]*m/g, '');
const line = value => JSON.stringify(value) + '\n';
const assistant = (...content) => ({ type: 'assistant', timestamp: '2026-12-01T12:34:56Z', message: { role: 'assistant', content } });

test('thousands of activity pings collapse into one meaningful thinking indicator', () => {
  const f = new LogFormatter(); let output = '';
  for (let i = 0; i < 3190; i++) output += f.push(line({ type: 'system', subtype: 'thinking_tokens', session_id: 'PRIVATE_SESSION', uuid: `PRIVATE_${i}` }));
  output += f.end();
  const text = plain(output);
  assert.ok(text.length < 300); assert.match(text, /THINK/); assert.match(text, /3,?190/);
  assert.equal(text.includes('PRIVATE_'), false);
});

test('large Claude Read results are parsed and summarized instead of raw JSON or file dumps', () => {
  const f = new LogFormatter();
  let output = f.push(line({ type: 'system', subtype: 'init', cwd: '/work/project', model: 'test-model', tools: ['PRIVATE_TOOL_METADATA'] }));
  output += f.push(line(assistant({ type: 'tool_use', id: 'read-1', name: 'Read', input: { file_path: '/work/project/src/example.ts' } })));
  const content = Array.from({ length: 900 }, (_, i) => `${i + 1}→ PRIVATE_SOURCE_LINE_${i} ${'x'.repeat(30)}`).join('\n');
  const record = line({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'read-1', content }] }, tool_use_result: { type: 'text', file: { numLines: 900 } } });
  assert.ok(record.length > 16384); assert.ok(record.length < maxRecordCharacters);
  for (let i = 0; i < record.length; i += 16384) output += f.push(record.slice(i, i + 16384));
  output += f.end();
  const text = plain(output);
  assert.ok(text.includes('src/example.ts')); assert.match(text, /900 lines/); assert.match(text, /RESULT/);
  assert.ok(text.length < 1200); assert.equal(text.includes('PRIVATE_SOURCE_LINE_899'), false);
  assert.equal(text.includes('"tool_use_id"'), false); assert.equal(text.includes('PRIVATE_TOOL_METADATA'), false);
});

test('Bash descriptions and short command previews replace enormous multiline command dumps', () => {
  const f = new LogFormatter();
  const command = "python3 - <<'PY'\n" + 'PRIVATE_SCRIPT_BODY\n'.repeat(400) + 'PY';
  const output = plain(f.push(line(assistant({ type: 'tool_use', id: 'bash-1', name: 'Bash', input: { description: 'Check route contracts', command } }))) + f.end());
  assert.ok(output.includes('Check route contracts')); assert.ok(output.includes('python3'));
  assert.ok(output.length < 600); assert.equal(output.includes('PRIVATE_SCRIPT_BODY'), false);
});

test('tool failures remain prominent with concise diagnostics and correlated action names', () => {
  const f = new LogFormatter();
  f.push(line(assistant({ type: 'tool_use', id: 'bash-fail', name: 'Bash', input: { description: 'Run tests', command: 'npm test' } })));
  const text = plain(f.push(line({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'bash-fail', is_error: true, content: 'Exit code: 1\nTypeError: missing value\n at test.ts:42' }] } })));
  assert.match(text, /ERROR/); assert.ok(text.includes('Run tests')); assert.ok(text.includes('TypeError'));
});

test('producer timestamps are retained when replaying an existing log', () => {
  const f = new LogFormatter(() => new Date(2030, 0, 1, 0, 0, 0));
  const timestamp = '2026-12-01T12:34:56Z';
  const expected = new Date(timestamp).toLocaleTimeString('en-GB', { hour12: false });
  const output = plain(f.push(line({ timestamp, level: 'info', message: 'Recorded earlier' })));
  assert.ok(output.startsWith(expected));
});

test('full-detail mode remains available without changing saved log records', () => {
  const f = new LogFormatter(undefined, { compact: false });
  const text = plain(f.push(line(assistant({ type: 'tool_use', name: 'Bash', input: { command: 'line one\nFULL_DETAIL_MARKER' } }))) + f.end());
  assert.ok(text.includes('FULL_DETAIL_MARKER'));
});

test('background task/progress metadata and injected skill context become concise progress lines', () => {
  const f = new LogFormatter();
  const events = [
    { type: 'system', subtype: 'task_started', description: 'Run focused tests', tool_use_id: 'PRIVATE_TASK', task_id: 'PRIVATE_ID' },
    { type: 'tool_progress', tool_name: 'Bash', tool_use_id: 'PRIVATE_TASK', elapsed_time_seconds: 12, uuid: 'PRIVATE_UUID' },
    { type: 'system', subtype: 'task_notification', status: 'completed', summary: 'Focused tests passed', output_file: '/PRIVATE_OUTPUT', task_id: 'PRIVATE_ID' },
    { type: 'user', message: { content: [{ type: 'text', text: 'Base directory for this skill: /PRIVATE_SKILL\n' + 'PRIVATE_SKILL_BODY\n'.repeat(300) }] } },
  ];
  const output = plain(events.map(e => f.push(line(e))).join('') + f.end());
  assert.ok(output.includes('Run focused tests')); assert.ok(output.includes('Focused tests passed'));
  assert.equal(output.includes('PRIVATE_'), false); assert.ok(output.length < 700);
});

test('deep stream-event envelopes cannot overflow the formatter stack', () => {
  const record = '{"type":"stream_event","event":'.repeat(6000) + '{"type":"text","text":"nested"}' + '}'.repeat(6000) + '\n';
  assert.ok(record.length < maxRecordCharacters);
  for (const compact of [true, false]) {
    const f = new LogFormatter(undefined, { compact });
    const output = plain(f.push(record) + f.end());
    assert.match(output, compact ? /full details in log/ : /nested details; original log preserved/);
    assert.ok(output.length < 5000);
  }
});

test('tool correlation summaries retain bounded names and titles', () => {
  const action = summarizeTool({ name: 'N'.repeat(200000), input: { description: 'D'.repeat(200000), command: 'C'.repeat(200000) } });
  assert.ok(action.name.length <= 80); assert.ok(action.title.length <= 203); assert.ok(action.preview.length <= 112);
});
