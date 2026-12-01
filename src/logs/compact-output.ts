import { AnsiFilter } from './ansi-filter.js';

type Item = Record<string, unknown>;
const text = (value: unknown) => typeof value === 'string' ? value : undefined;
export function shorten(value: string, size = 120): string {
  const clean = new AnsiFilter().push(value).replace(/\x1b\[[0-9;:]*m/g, '').replace(/[\r\n\t]+/g, ' ');
  return clean.length <= size ? clean : clean.slice(0, size - 1) + '…';
}
export function preview(value: string, lines: number, characters: number): string {
  const rows = value.split(/\r?\n/);
  if (rows.length <= lines && value.length <= characters) return value;
  // Truncated previews use plain text, so cutting a source escape cannot affect later output.
  const clean = new AnsiFilter().push(value).replace(/\x1b\[[0-9;:]*m/g, '');
  const shown = clean.split(/\r?\n/).slice(0, lines).join('\n').slice(0, characters);
  return `${shown}\n… ${rows.length} lines, ${value.length.toLocaleString('en-US')} characters; full details in log`;
}
export interface ToolAction { name: string; title: string; preview?: string }
export function summarizeTool(item: Item, cwd?: string): ToolAction {
  const name = shorten(text(item.name) ?? 'tool', 80);
  const input = item.input !== null && typeof item.input === 'object' ? item.input as Item : {};
  const path = text(input.file_path) ?? text(input.path);
  let target = path;
  if (path && cwd && path.startsWith(cwd.replace(/\/$/, '') + '/')) target = path.slice(cwd.replace(/\/$/, '').length + 1);
  else if (path && path.length > 90) target = '…/' + path.split('/').slice(-2).join('/');
  const command = text(input.command);
  if (command !== undefined) {
    const count = command.split('\n').length;
    return { name, title: `${name} · ${shorten(text(input.description) ?? 'Run command')}`, preview: `$ ${shorten(command.split('\n')[0] ?? '', 110)}${count > 1 ? `  (+${count - 1} script lines)` : ''}` };
  }
  const description = target ?? text(input.description) ?? text(input.pattern) ?? text(input.skill);
  return { name, title: `${name}${description ? ` · ${shorten(description)}` : ''}` };
}
