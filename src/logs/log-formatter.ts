import { preview, shorten, summarizeTool, type ToolAction } from './compact-output.js';

const reset = '\x1b[0m', dim = '\x1b[2m', bold = '\x1b[1m';
const colors: Record<string, string> = {
  INFO: '\x1b[36m', DEBUG: '\x1b[90m', TRACE: '\x1b[90m', WARN: '\x1b[33m', ERROR: '\x1b[31m', FATAL: '\x1b[31m',
  ASSIST: '\x1b[34m', THINK: '\x1b[35m', TOOL: '\x1b[33m', INPUT: '\x1b[90m', RESULT: '\x1b[32m', USER: '\x1b[36m', SYSTEM: '\x1b[90m', DATA: '\x1b[90m',
};
export const maxRecordCharacters = 256 * 1024;
const maxDetailCharacters = 16 * 1024;
type RecordValue = Record<string, unknown>;
const object = (value: unknown): RecordValue | undefined => value !== null && typeof value === 'object' && !Array.isArray(value) ? value as RecordValue : undefined;
const string = (value: unknown): string | undefined => typeof value === 'string' ? value : undefined;
function roleKind(role: unknown): string | undefined {
  switch (role) {
    case 'assistant': case 'text': return 'ASSIST';
    case 'thinking': case 'reasoning': return 'THINK';
    case 'tool': return 'RESULT';
    case 'user': return 'USER';
    case 'system': return 'SYSTEM';
    default: return undefined;
  }
}

function detail(value: unknown): string {
  if (typeof value === 'string') {
    try { return detail(JSON.parse(value)); } catch { return value; }
  }
  // Bound indentation amplification and recursion, even for adversarial JSON records.
  let nodes = 0;
  const shallow = (item: unknown, depth: number): boolean => {
    if (++nodes > 1000 || depth > 6) return false;
    return item === null || typeof item !== 'object' || Object.values(item).every(child => shallow(child, depth + 1));
  };
  if (!shallow(value, 0)) {
    const depths = new WeakMap<object, number>();
    let count = 0;
    const limited = JSON.stringify(value, function (this: object, _key: string, child: unknown) {
      const depth = depths.get(this) ?? 0;
      if (++count > 1000) return '[display limit; original log preserved]';
      if (child !== null && typeof child === 'object') {
        if (depth >= 6) return '[nested details; original log preserved]';
        depths.set(child, depth + 1);
      }
      return child;
    }, 2) ?? '';
    return limited.length <= maxDetailCharacters * 4 ? limited : limited.slice(0, maxDetailCharacters * 4) + '\n[display limit; original log preserved]';
  }
  const compact = JSON.stringify(value) ?? '';
  const pretty = JSON.stringify(value, null, 2) ?? '';
  return pretty.length <= maxDetailCharacters * 4 ? pretty : compact;
}
function time(date: Date): string { return [date.getHours(), date.getMinutes(), date.getSeconds()].map(x => String(x).padStart(2, '0')).join(':'); }
function duration(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  return seconds >= 3600 ? `${Math.floor(seconds / 3600)}:${String(Math.floor(seconds / 60) % 60).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')}` : `${String(Math.floor(seconds / 60)).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')}`;
}
export function agentHeader(agentName: string, agentId: string, task?: string): string {
  const palette = ['\x1b[36m', '\x1b[35m', '\x1b[34m'];
  const shade = palette[[...agentId].reduce((sum, c) => sum + c.codePointAt(0)!, 0) % palette.length]!;
  return `\r\n${shade}╭─ GLM AGENT${reset}\r\n${shade}│${reset} ${bold}${agentName}${reset}\r\n${shade}│${reset} ${dim}${agentId}${reset}  ${colors.INFO}RUNNING${reset}\r\n${task ? `${shade}│${reset} ${task}\r\n` : ''}${shade}╰──────────────────────${reset}\r\n\r\n`;
}
export function agentFooter(status: string, exitCode: number | undefined, elapsedMs: number, records: number, bytes: number): string {
  const shade = status === 'completed' ? colors.RESULT : status === 'failed' ? colors.ERROR : colors.WARN;
  const size = bytes >= 1024 ? `${(bytes / 1024).toFixed(1)} KiB` : `${bytes} bytes`;
  return `${reset}\r\n${shade}╭─ ${bold}${status.toUpperCase()}${reset}${exitCode === undefined ? '' : `  ${dim}exit ${exitCode}${reset}`}\r\n${shade}│${reset} Elapsed ${duration(elapsedMs)}  ${dim}· ${records} records · ${size}${reset}\r\n${shade}╰──────────────────────${reset}\r\n`;
}

/** Bounded JSONL/plain-text presentation. It never writes to an agent log file. */
export class LogFormatter {
  records = 0;
  private pending = '';
  private passthrough = false;
  private plainColored = false;
  private sourceHasAnsi = false;
  private skipSeparator = false;
  private idleFlushes = 0;
  private deltaKind: string | undefined;
  private deltaEndsWithNewline = false;
  private activity = 0;
  private cwd: string | undefined;
  private sourceDate: Date | undefined;
  private lastSourceDate: Date | undefined;
  private resultMetadata: RecordValue | undefined;
  private tools = new Map<string, ToolAction>();
  private compact: boolean;
  constructor(private clock: () => Date = () => new Date(), options: { compact?: boolean } = {}) { this.compact = options.compact ?? true; }

  private prefix(kind?: string): string {
    const stamp = time(this.sourceDate ?? this.clock());
    return kind ? `${dim}${stamp}${reset} ${colors[kind] ?? colors.INFO}${kind.padEnd(6)}${reset} ` : `${stamp} │ `;
  }
  private closeDelta(): string {
    if (!this.deltaKind) return '';
    this.deltaKind = undefined;
    return `${reset}${this.deltaEndsWithNewline ? '' : '\r\n'}`;
  }
  private block(kind: string, text: string): string {
    if (this.compact && kind === 'USER' && text.startsWith('Base directory for this skill:')) text = `Skill context loaded · ${text.split('\n').length} lines`;
    if (this.compact) text = preview(text, kind === 'THINK' ? 3 : kind === 'ASSIST' ? 16 : 8, kind === 'THINK' ? 360 : kind === 'ASSIST' ? 1800 : 1000);
    return this.closeDelta() + this.prefix(kind) + text.replaceAll('\n', '\n              │ ') + '\r\n';
  }
  private finishActivity(): string {
    if (!this.activity) return '';
    const count = this.activity; this.activity = 0;
    return `\r${this.prefix('THINK')}Thinking · ${count.toLocaleString('en-US')} activity updates        \r\n`;
  }
  private toolResult(item: RecordValue, depth = 0): string {
    if (!this.compact) return this.content(item.content ?? item.output, item.is_error === true ? 'ERROR' : 'RESULT', depth + 1);
    const id = string(item.tool_use_id), action = id ? this.tools.get(id) : undefined;
    if (id) this.tools.delete(id);
    const content = item.content ?? item.output;
    const body = typeof content === 'string' ? content : detail(content);
    const file = object(this.resultMetadata?.file);
    const count = typeof file?.numLines === 'number' && Number.isSafeInteger(file.numLines) && file.numLines >= 0 ? file.numLines : body ? body.split('\n').length : 0;
    const failed = item.is_error === true;
    let output = this.block(failed ? 'ERROR' : 'RESULT', `${action?.title ?? 'Tool result'} · ${failed ? 'failed' : 'done'}${count ? ` · ${count} lines` : ''}`);
    if (body && (failed || action?.name !== 'Read')) output += this.block(failed ? 'ERROR' : 'RESULT', preview(body, failed ? 6 : 3, failed ? 900 : 400));
    return output;
  }
  private delta(kind: string, text: string, key = kind): string {
    if (!text) return '';
    let prefix = '';
    if (this.deltaKind !== key) { prefix = this.closeDelta() + this.prefix(kind); this.deltaKind = key; }
    this.deltaEndsWithNewline = text.endsWith('\n');
    return prefix + text;
  }
  private content(value: unknown, kind = 'ASSIST', depth = 0): string {
    if (typeof value === 'string') return this.block(kind, /^\s*[\[{]/.test(value) ? detail(value) : value);
    if (depth > 8) return this.block('DATA', detail(value));
    if (Array.isArray(value)) return value.map(item => this.content(item, kind, depth + 1)).join('');
    const item = object(value);
    if (!item) return value === undefined ? '' : this.block('DATA', detail(value));
    const type = string(item.type);
    if (type === 'tool_use' || type === 'function_call' || type === 'tool_call') {
      const input = item.input ?? item.arguments ?? item.args;
      const action = summarizeTool({ ...item, input }, this.cwd);
      const id = string(item.id);
      if (id && id.length <= 256) {
        if (this.tools.size >= 512) this.tools.delete(this.tools.keys().next().value!);
        this.tools.set(id, action);
      }
      if (this.compact) {
        const known = /^(Read|Write|Edit|Skill|Grep|Glob)$/i.test(action.name);
        return this.block('TOOL', `${action.title}${action.preview ? '\n' + action.preview : input === undefined || known ? '' : '\n' + preview(detail(input), 3, 250)}`);
      }
      return this.block('TOOL', `${string(item.name) ?? 'tool'}${input === undefined ? '' : `\n${detail(input)}`}`);
    }
    if (type === 'tool_result') return this.toolResult(item, depth);
    const text = string(item.thinking) ?? string(item.reasoning_content) ?? string(item.text) ?? string(item.content);
    return text === undefined ? this.block(kind === 'ASSIST' ? 'DATA' : kind, detail(item)) : this.block(type === 'thinking' || type === 'reasoning' ? 'THINK' : kind, text);
  }
  private message(item: RecordValue, fallbackKind = 'ASSIST'): string {
    let output = item.content === null || item.content === undefined ? '' : this.content(item.content, roleKind(item.role) ?? fallbackKind);
    const legacy = object(item.function_call);
    if (legacy) output += this.content({ type: 'function_call', name: legacy.name, arguments: legacy.arguments });
    if (Array.isArray(item.tool_calls)) for (const call of item.tool_calls) {
      const fn = object(object(call)?.function);
      output += fn ? this.content({ type: 'function_call', name: fn.name, arguments: fn.arguments }) : this.block('DATA', detail(call));
    }
    return output || this.block('DATA', detail(item));
  }
  private structured(value: unknown, depth = 0): string {
    if (depth > 8) return this.block('DATA', detail(value));
    const item = object(value);
    if (!item) return this.block('DATA', detail(value));
    const type = string(item.type), event = object(item.event);
    if (type === 'system' && item.subtype === 'thinking_tokens') {
      this.activity++;
      return this.activity === 1 ? this.closeDelta() + this.prefix('THINK') + 'Thinking…' : '';
    }
    if (type === 'system' && item.subtype === 'init') {
      this.cwd = string(item.cwd);
      return this.block('SYSTEM', `Session started${typeof item.model === 'string' ? ' · ' + shorten(item.model) : ''}`);
    }
    if (type === 'system' && item.subtype === 'hook_started') return '';
    if (type === 'system' && item.subtype === 'hook_response') {
      const failed = item.outcome === 'error' || (typeof item.exit_code === 'number' && item.exit_code !== 0);
      return failed ? this.block('ERROR', `Hook ${shorten(string(item.hook_name) ?? 'startup')} failed\n${string(item.stderr) ?? string(item.output) ?? ''}`) : '';
    }
    if (type === 'system' && item.subtype === 'task_started') return this.block('SYSTEM', `Task started · ${shorten(string(item.description) ?? 'background command')}`);
    if (type === 'system' && item.subtype === 'task_notification') return this.block(item.status === 'failed' ? 'ERROR' : 'RESULT', `Task ${shorten(string(item.status) ?? 'updated', 30)} · ${shorten(string(item.summary) ?? 'background command')}`);
    if (type === 'tool_progress') {
      const seconds = typeof item.elapsed_time_seconds === 'number' && Number.isFinite(item.elapsed_time_seconds) ? Math.max(0, Math.floor(item.elapsed_time_seconds)) : undefined;
      return this.block('TOOL', `${shorten(string(item.description) ?? string(item.tool_name) ?? 'Tool')} · running${seconds === undefined ? '' : ` · ${seconds}s`}`);
    }
    if (type === 'stream_event' && event) return this.structured(event, depth + 1);
    if (type === 'content_block_delta') {
      const delta = object(item.delta);
      if (delta) {
        if (typeof delta.text === 'string') return this.delta('ASSIST', delta.text);
        if (typeof delta.thinking === 'string') return this.delta('THINK', delta.thinking);
        if (typeof delta.partial_json === 'string') return this.delta('INPUT', delta.partial_json);
      }
    }
    if (type === 'content_block_start' && item.content_block !== undefined) return this.content(item.content_block);
    if (type === 'content_block_stop' || type === 'message_stop') return this.closeDelta();
    if (Array.isArray(item.choices)) {
      // Multiple completions can be interleaved; show their indexed envelopes intact.
      if (item.choices.length > 1 || item.choices.some(value => { const index = object(value)?.index; return typeof index === 'number' && index !== 0; })) return this.block('DATA', detail(item));
      let rendered = item.choices.map((value, index) => {
        const choice = object(value); if (!choice) return this.block('DATA', detail(value));
        const delta = object(choice.delta), message = object(choice.message);
        if (!delta) return message ? this.message(message) : typeof choice.text === 'string' ? this.block('ASSIST', choice.text) : this.block('DATA', detail(choice));
        let output = '';
        if (typeof delta.reasoning_content === 'string') output += this.delta('THINK', delta.reasoning_content, `THINK:${index}`);
        if (typeof delta.content === 'string') output += this.delta('ASSIST', delta.content);
        const legacy = object(delta.function_call);
        if (typeof legacy?.name === 'string') output += this.block('TOOL', legacy.name);
        if (typeof legacy?.arguments === 'string') output += this.delta('INPUT', legacy.arguments, 'INPUT:legacy');
        if (Array.isArray(delta.tool_calls)) for (const call of delta.tool_calls) {
          const tool = object(call), fn = object(tool?.function);
          if (typeof fn?.name === 'string') output += this.block('TOOL', fn.name);
          const toolIndex = typeof tool?.index === 'number' && Number.isSafeInteger(tool.index) ? tool.index : 0;
          if (typeof fn?.arguments === 'string') output += this.delta('INPUT', fn.arguments, `INPUT:${index}:${toolIndex}`);
        }
        return output || (choice.finish_reason ? this.closeDelta() : '');
      }).join('');
      if (item.usage !== undefined) rendered += this.block('INFO', `Usage\n${detail(item.usage)}`);
      return rendered || this.block('DATA', detail(item));
    }
    const message = object(item.message);
    if (message) return this.message(message, roleKind(type) ?? 'ASSIST');
    if (type === 'tool_result') return this.toolResult(item);
    if (type === 'tool_use' || type === 'function_call' || type === 'tool_call') return this.content(item);
    const error = object(item.error);
    if (item.error !== undefined || type === 'error') {
      const message = string(item.error) ?? string(error?.message) ?? string(item.message);
      const stack = string(error?.stack) ?? string(item.stack);
      return this.block('ERROR', stack ? `${message && !stack.includes(message) ? message + '\n' : ''}${stack}` : message ?? detail(item.error ?? item));
    }
    if (type === 'result') return this.content(item.result ?? item.message ?? item, item.is_error === true ? 'ERROR' : 'RESULT');
    const role = string(item.role) ?? type;
    const kind = roleKind(role);
    if (item.content !== undefined) return this.content(item.content, kind ?? 'INFO');
    const text = string(item.message) ?? string(item.text) ?? string(item.thinking) ?? string(item.reasoning_content);
    let level = (string(item.level) ?? string(item.severity) ?? '').toUpperCase();
    if (level === 'WARNING') level = 'WARN';
    if (level === 'CRITICAL' || level === 'ERR') level = 'ERROR';
    const stack = string(item.stack);
    const body = stack ? `${text && !stack.includes(text) ? text + '\n' : ''}${stack}` : text;
    return body === undefined ? this.block('DATA', detail(item)) : this.block(kind ?? (colors[level] ? level : 'INFO'), body);
  }
  private plain(text: string, complete: boolean): string {
    this.sourceHasAnsi ||= /[\x1b\u009b]/.test(text);
    // Do not reset source SGR styles between plain lines; they may span newlines.
    const level = this.sourceHasAnsi ? undefined : /^\s*(?:\[(WARN|ERROR|FATAL|DEBUG|INFO|TRACE)\]|(WARN|ERROR|FATAL|DEBUG|INFO|TRACE)\b)/i.exec(text);
    this.plainColored = !!level;
    const shade = level ? colors[(level[1] ?? level[2])!.toUpperCase()]! : '';
    return this.closeDelta() + this.prefix() + shade + text + (complete ? `${this.plainColored ? reset : ''}\n` : '');
  }
  private record(line: string): string {
    if (!line.trim()) return this.deltaKind ? '' : line + '\n';
    this.records++;
    const payload = line.trim().replace(/^data:\s*/, '');
    if (/^data:\s*/.test(line.trim()) && payload === '[DONE]') return this.closeDelta();
    let value: unknown;
    try { value = JSON.parse(payload); } catch { this.sourceDate = undefined; return this.finishActivity() + this.plain(line, true); }
    return this.render(value);
  }
  private render(value: unknown): string {
    const item = object(value), timestamp = item?.timestamp ?? item?.written_at;
    if (typeof timestamp === 'string' && timestamp.length <= 64) {
      const date = new Date(timestamp);
      if (Number.isFinite(date.getTime())) this.lastSourceDate = date;
    }
    this.sourceDate = this.lastSourceDate;
    this.resultMetadata = object(item?.tool_use_result);
    const activity = item?.type === 'system' && item.subtype === 'thinking_tokens';
    return (activity ? '' : this.finishActivity()) + this.structured(value);
  }
  push(input: string): string {
    if (input.length) this.idleFlushes = 0;
    let output = '', start = 0;
    while (start < input.length) {
      const newline = input.indexOf('\n', start), end = newline < 0 ? input.length : newline;
      const text = input.slice(start, end);
      if (this.skipSeparator) {
        if (!text.trim()) { this.skipSeparator = newline < 0; start = newline < 0 ? input.length : end + 1; continue; }
        this.skipSeparator = false;
      }
      if (this.passthrough) {
        if (/[\x1b\u009b]/.test(text)) {
          this.sourceHasAnsi = true;
          // Restore our own color before a source escape, even when it spans reads.
          if (this.plainColored) output += reset;
          this.plainColored = false;
        }
        output += text;
        if (newline >= 0) { output += `${this.plainColored ? reset : ''}\n`; this.passthrough = false; }
      } else if (this.pending.length + text.length > maxRecordCharacters) {
        this.records++; output += this.plain(this.pending + text, newline >= 0); this.pending = '';
        this.passthrough = newline < 0;
      } else {
        this.pending += text;
        if (newline >= 0) { output += this.record(this.pending); this.pending = ''; }
      }
      start = newline < 0 ? input.length : end + 1;
    }
    return output;
  }
  flushPartial(): string {
    if (!this.pending) return '';
    const trimmed = this.pending.trim().replace(/^data:\s*/, '');
    if (/^[\[{]/.test(trimmed)) {
      try {
        const value: unknown = JSON.parse(trimmed);
        this.records++; this.pending = ''; this.skipSeparator = true;
        return this.render(value);
      } catch {
        // Common human-readable progress prefixes are not partial JSON arrays.
        if (!/^\[(?:[A-Za-z][A-Za-z _-]*|\d+\/\d+)\]/.test(trimmed) && ++this.idleFlushes < 10) return '';
      }
    }
    const text = this.pending; this.pending = ''; this.records++; this.passthrough = true;
    return this.plain(text, false);
  }
  end(): string {
    let output = '';
    if (this.pending) { output = this.record(this.pending); this.pending = ''; }
    if (this.passthrough) { output += `${this.plainColored ? reset : ''}\r\n`; this.passthrough = false; }
    return output + this.finishActivity() + this.closeDelta();
  }
}
