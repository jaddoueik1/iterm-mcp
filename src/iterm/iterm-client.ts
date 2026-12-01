import { execFile, type ExecFileOptionsWithStringEncoding } from 'node:child_process';
import { homedir } from 'node:os';
import { isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as pause } from 'node:timers/promises';
import { z } from 'zod';
import { uuid, type Direction } from '../security/input-validation.js';
import type { CreatedSession, Iterm, SessionInfo, Target } from '../types.js';

const actions = ['open', 'snapshot', 'split', 'close-pane', 'close-window'] as const;
type Action = typeof actions[number];
type Runner = (file: string, args: string[], options: ExecFileOptionsWithStringEncoding, callback: (error: Error | null, stdout: string, stderr: string) => void) => unknown;
type ScriptRunner = (action: Action, args: string[]) => Promise<string>;
const windowId = z.string().regex(/^[1-9][0-9]{0,11}$/);
const sessionId = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9:._-]{0,159}$/);
const ownership = z.string().refine(s => s.split(':').length === 3 && s.split(':').every(v => uuid.safeParse(v).success));
const targetSchema = z.object({ windowId, sessionId, owner: ownership });
const scriptPath = fileURLToPath(new URL('./scripts/monitor.applescript', import.meta.url));

export function runAppleScript(action: Action, args: string[], timeoutMs: number, runner: Runner = execFile): Promise<string> {
  if (!actions.includes(action)) return Promise.reject(new Error('Unsupported monitor operation'));
  if (process.platform !== 'darwin' && runner === execFile) return Promise.reject(new Error('Native monitoring requires macOS and iTerm2'));
  return new Promise((resolve, reject) => {
    runner('/usr/bin/osascript', [scriptPath, action, ...args], {
      encoding: 'utf8', shell: false, timeout: timeoutMs, killSignal: 'SIGKILL', maxBuffer: 65536,
      env: { HOME: homedir(), PATH: '/usr/bin:/bin', LANG: 'en_US.UTF-8' }, windowsHide: true,
    }, (error, stdout) => {
      if (error) {
        const timedOut = (error as Error & { killed?: boolean }).killed;
        reject(new Error(timedOut ? 'iTerm2 AppleScript timeout; inspect dedicated monitor windows before retrying' : 'iTerm2 AppleScript failed; check Automation permission and managed session ownership'));
      } else resolve(stdout.trim());
    });
  });
}

// iTerm2 accepts an initial command string, not argv. All components are fixed paths,
// local configuration or generated UUIDs, and every argument is POSIX single-quoted.
function quote(value: string): string {
  if (/[\x00-\x1f\x7f]/.test(value)) throw new Error('Unsafe command component');
  return `'${value.replaceAll("'", "'\"'\"'")}'`;
}
export function viewerCommand(root: string, instanceId: string, workspaceId: string, paneId: string): string {
  if (!isAbsolute(root) || !isAbsolute(process.execPath)) throw new Error('Expected absolute local paths');
  for (const id of [instanceId, workspaceId, paneId]) uuid.parse(id);
  const helper = fileURLToPath(new URL('../logs/log-viewer.js', import.meta.url));
  return '/usr/bin/env -i ' + [
    `HOME=${homedir()}`, 'PATH=/usr/bin:/bin', 'LANG=en_US.UTF-8', 'TERM=xterm-256color',
    process.execPath, '--', helper, root, instanceId, workspaceId, paneId,
  ].map(quote).join(' ');
}
function positive(value: string | undefined): number {
  if (!value || !/^[0-9]+$/.test(value)) throw new Error('Invalid iTerm2 response');
  const n = Number(value); if (!Number.isSafeInteger(n) || n <= 0 || n > 100000) throw new Error('Invalid iTerm2 response');
  return n;
}
function created(text: string): CreatedSession {
  const row = text.split('\t');
  if (row.length !== 4) throw new Error('Invalid iTerm2 response');
  try { return { windowId: windowId.parse(row[0]), sessionId: sessionId.parse(row[1]), columns: positive(row[2]), rows: positive(row[3]) }; }
  catch { throw new Error('Invalid iTerm2 response'); }
}

export class ItermClient implements Iterm {
  private run: ScriptRunner;
  constructor(timeoutMs: number, runner?: ScriptRunner, private minColumns = 30, private minRows = 6) {
    this.run = runner ?? ((action, args) => runAppleScript(action, args, timeoutMs));
  }
  command = viewerCommand;
  async openWindow(owner: string, command: string): Promise<CreatedSession> {
    ownership.parse(owner);
    return created(await this.run('open', [owner, command]));
  }
  async snapshot(id: string): Promise<SessionInfo[] | null> {
    windowId.parse(id);
    let text = '';
    for (let attempt = 0; attempt < 5; attempt++) {
      text = (await this.run('snapshot', [id])).trim();
      if (text !== 'changing') break;
      await pause(50);
    }
    if (text === 'changing') throw new Error('iTerm2 AppleScript session list kept changing; retry inspection');
    if (text === 'missing') return null;
    if (text === '') return [];
    return text.split('\n').map(line => {
      const row = line.split('\t');
      if (row.length !== 4 || (row[1]?.length ?? 0) > 200) throw new Error('Invalid iTerm2 response');
      return { sessionId: sessionId.parse(row[0]), owner: row[1]!, columns: positive(row[2]), rows: positive(row[3]) };
    });
  }
  async split(target: Target, owner: string, direction: Direction, command: string): Promise<CreatedSession> {
    targetSchema.parse(target); ownership.parse(owner);
    z.enum(['horizontal', 'vertical']).parse(direction);
    const result = created(await this.run('split', [target.windowId, target.sessionId, target.owner, owner, direction, command, String(this.minColumns), String(this.minRows)]));
    if (result.windowId !== target.windowId || result.sessionId === target.sessionId) throw new Error('Invalid iTerm2 split response');
    return result;
  }
  async closePane(target: Target): Promise<void> {
    targetSchema.parse(target);
    const result = await this.run('close-pane', [target.windowId, target.sessionId, target.owner]);
    if (!['closed', 'missing'].includes(result)) throw new Error('Invalid iTerm2 close response');
  }
  async closeWindow(id: string, expected: Target[]): Promise<void> {
    windowId.parse(id);
    for (const t of expected) { targetSchema.parse(t); if (t.windowId !== id) throw new Error('Managed window identity mismatch'); }
    const result = await this.run('close-window', [id, ...expected.flatMap(t => [t.sessionId, t.owner])]);
    if (!['closed', 'missing'].includes(result)) throw new Error('Invalid iTerm2 close response');
  }
}
