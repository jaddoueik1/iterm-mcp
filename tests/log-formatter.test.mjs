import test from 'node:test';
import assert from 'node:assert/strict';
import { LogFormatter, agentFooter, maxRecordCharacters } from '../dist/logs/log-formatter.js';
import { AnsiFilter } from '../dist/logs/ansi-filter.js';

const plain = text => text.replace(/\u001b\[[0-9;:]*m/g, '');
const formatter = () => new LogFormatter(() => new Date(2026, 11, 1, 12, 34, 56), { compact: false });

test('partial text appears before a newline, retaining Unicode, blank lines, CR and existing ANSI styles', () => {
  const f = formatter();
  assert.equal(f.push('Working…'), '');
  assert.equal(plain(f.flushPartial()), '12:34:56 │ Working…');
  assert.equal(f.push(' still running\r\n\n'), ' still running\r\n\n');
  assert.equal(f.records, 1);
  const g = formatter();
  assert.equal(g.push('\u001b[31mred\nnext line\u001b[0m\n'), '12:34:56 │ \u001b[31mred\n12:34:56 │ next line\u001b[0m\n');
});

test('JSON split across reads is decoded once and consecutive stream deltas remain one readable message', () => {
  const f = formatter();
  assert.equal(f.push('{"choices":[{"delta":'), ''); assert.equal(f.flushPartial(), '');
  let output = f.push('{"content":"Hello "}}]}\n');
  output += f.push('{"choices":[{"delta":{"content":"🌍"}}]}\n');
  output += f.end();
  assert.match(plain(output), /ASSIST\s+Hello 🌍/);
  assert.equal((plain(output).match(/ASSIST/g) ?? []).length, 1);
});

test('complete JSON without a newline appears on idle flush and its later separator is not duplicated', () => {
  const f = formatter();
  f.push('{"message":"hello"}');
  assert.match(plain(f.flushPartial()), /INFO\s+hello/);
  assert.equal(f.push('\n'), '');
  assert.equal(f.records, 1);
});

test('oversized and malformed records stream without accumulating an entire log or losing text', () => {
  const f = formatter(), big = '{' + 'a'.repeat(maxRecordCharacters + 1);
  const output = f.push(big) + f.push('tail\n{"broken":\n') + f.end();
  assert.ok(output.includes(big + 'tail\n'));
  assert.ok(output.includes('{"broken":'));
  assert.equal(f.records, 2);
});

test('deeply nested JSON details and malformed tool metadata cannot crash the viewer', () => {
  const f = formatter();
  const nested = '['.repeat(7000) + '1' + ']'.repeat(7000) + '\n';
  assert.doesNotThrow(() => f.push(nested));
  const malicious = '{"choices":[{"delta":{"tool_calls":[{"index":{"toString":1},"function":{"arguments":"{}"}}]}}]}\n';
  assert.doesNotThrow(() => f.push(malicious));
});

test('logger warning aliases, error stacks, and function-call arguments are presented readably', () => {
  const f = formatter();
  let output = f.push(JSON.stringify({ level: 'warning', message: 'Retrying' }) + '\n');
  output += f.push(JSON.stringify({ error: { message: 'Failed to read', stack: 'Error: Failed to read\n    at reader.ts:4' } }) + '\n');
  output += f.push(JSON.stringify({ type: 'function_call', name: 'read_file', arguments: '{"path":"src/main.ts"}' }) + '\n');
  const text = plain(output);
  assert.match(text, /WARN\s+Retrying/); assert.ok(text.includes('at reader.ts:4'));
  assert.match(text, /"path": "src\/main.ts"/);
});

test('decoded JSON terminal actions are filtered while SGR colors and genuine message text survive', () => {
  const f = formatter(), filter = new AnsiFilter();
  const source = JSON.stringify({ message: '\u001b[32mgreen\u001b[0m\u001b]52;c;HIDDEN\u0007ok' }) + '\n';
  const output = filter.push(f.push(source) + f.end());
  assert.ok(output.includes('\u001b[32mgreen\u001b[0m')); assert.ok(output.includes('ok')); assert.equal(output.includes('HIDDEN'), false);
});

test('completion summaries distinguish failure/cancellation and show elapsed time and volume', () => {
  assert.match(plain(agentFooter('failed', 9, 65000, 3, 2048)), /FAILED.*exit 9/);
  assert.match(plain(agentFooter('cancelled', undefined, 3661000, 3, 10)), /Elapsed 1:01:01/);
  assert.match(plain(agentFooter('completed', 0, 5000, 10, 1024)), /10 records · 1.0 KiB/);
});

test('nested user/system roles, tool-call aliases and JSON tool results keep their meaning', () => {
  const f = formatter();
  let output = f.push(JSON.stringify({ type: 'user', message: { role: 'user', content: [{ type: 'text', text: 'Please check this' }] } }) + '\n');
  output += f.push(JSON.stringify({ message: { role: 'system', content: 'Task context' } }) + '\n');
  output += f.push(JSON.stringify({ type: 'tool_call', name: 'read_file', args: { path: 'README.md' } }) + '\n');
  output += f.push(JSON.stringify({ type: 'tool_result', content: '{"count":2}' }) + '\n');
  const text = plain(output);
  assert.match(text, /USER\s+Please check this/); assert.match(text, /SYSTEM\s+Task context/);
  assert.match(text, /TOOL\s+read_file/); assert.ok(text.includes('"path": "README.md"'));
  assert.ok(text.includes('"count": 2'));
});

test('full completion messages display function calls even when their text content is null', () => {
  const f = formatter();
  const output = plain(f.push(JSON.stringify({ choices: [{ message: { role: 'assistant', content: null, tool_calls: [{ type: 'function', function: { name: 'find_files', arguments: '{"glob":"*.ts"}' } }] } }] }) + '\n'));
  assert.match(output, /TOOL\s+find_files/); assert.ok(output.includes('"glob": "*.ts"'));
});

test('bracketed progress without a newline is not mistaken for incomplete JSON', () => {
  const f = formatter(); f.push('[WARN] still running');
  assert.ok(plain(f.flushPartial()).includes('[WARN] still running'));
});

test('JSON-looking plain prompts fall back to live text within bounded idle flushes', () => {
  for (const prompt of ['[~/project]$ ', '{main} > ', '[12:34:56] Waiting: ']) {
    const f = formatter(); f.push(prompt);
    let output = ''; for (let i = 0; i < 12; i++) output += f.flushPartial();
    assert.ok(plain(output).includes(prompt), prompt);
  }
});

test('usage-only and legacy function-call envelopes retain their meaningful data', () => {
  const f = formatter();
  let output = f.push(JSON.stringify({ choices: [], usage: { prompt_tokens: 10, completion_tokens: 3 } }) + '\n');
  output += f.push(JSON.stringify({ choices: [{ delta: { function_call: { name: 'read_file', arguments: '{"path":"README.md"}' } } }] }) + '\n');
  const text = plain(output + f.end());
  assert.ok(text.includes('prompt_tokens')); assert.ok(text.includes('10'));
  assert.ok(text.includes('read_file')); assert.ok(text.includes('README.md'));
});

test('multiple completion choices are kept distinct rather than merging their text', () => {
  const f = formatter();
  const first = { choices: [{ index: 0, delta: { content: 'Hello ' } }, { index: 1, delta: { content: 'Bonjour ' } }] };
  const second = { choices: [{ index: 0, delta: { content: 'world' } }, { index: 1, delta: { content: 'monde' } }] };
  const output = plain(f.push(JSON.stringify(first) + '\n' + JSON.stringify(second) + '\n') + f.end());
  assert.ok(output.includes('Hello')); assert.ok(output.includes('Bonjour'));
  assert.ok(output.includes('index') || output.includes('choice 1'), 'Choice identities remain visible');
  assert.equal(output.includes('Hello Bonjour worldmonde'), false);
});

test('top-level logger error stacks remain visible', () => {
  const f = formatter();
  const output = plain(f.push(JSON.stringify({ level: 'error', message: 'Read failed', stack: 'Error: Read failed\n    at reader.ts:42' }) + '\n'));
  assert.match(output, /ERROR/); assert.ok(output.includes('at reader.ts:42'));
});

test('plain DONE text is retained and only explicit SSE DONE is a control record', () => {
  const f = formatter(); assert.ok(plain(f.push('[DONE]\n')).includes('[DONE]'));
  assert.equal(f.push('data: [DONE]\n'), '');
});

test('split source SGR after a colored partial line does not introduce a reset at its newline', () => {
  const f = formatter(); f.push('ERROR: pending');
  f.flushPartial();
  const output = f.push('\u001b[3') + f.push('1mred\nnext line\u001b[0m\n');
  assert.equal(output.includes('red\u001b[0m\n'), false);
  assert.ok(output.includes('red\n12:34:56 │ next line\u001b[0m\n'));
});
