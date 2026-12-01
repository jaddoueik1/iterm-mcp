import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { readFileSync } from 'node:fs';
import { type Config, readConfig } from './config.js';
import { ItermClient } from './iterm/iterm-client.js';
import { LogManager } from './logs/log-manager.js';
import { Monitor } from './monitor.js';
import { schemas } from './security/input-validation.js';
import type { Iterm } from './types.js';

function publicError(error: unknown): string {
  if (error instanceof z.ZodError) return 'Invalid monitor tool input';
  const message = error instanceof Error ? error.message : '';
  // Only our fixed diagnostic messages reach the client. No native stderr, file data, or argv.
  if (/^(Unknown workspace identifier|Duplicate agent identifier|Total agent limit|Workspace limit|Workspace window|Parent window|Unknown or unavailable parent|Managed session ownership mismatch|Unrelated or unmanaged session|Monitor is shutting down|Monitor request queue capacity|New monitoring window is smaller|Managed log disk limit|iTerm2 AppleScript|Native monitoring requires|Workspace closure must|Workspace window is missing)/.test(message)) return message;
  return 'Monitor operation failed; check private directory permissions, managed session ownership, and iTerm2 Automation access';
}
export function createServer(monitor: Monitor): McpServer {
  const metadata = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version: string };
  const server = new McpServer({ name: 'glm-agent-monitor', version: metadata.version });
  async function result(work: () => Promise<unknown>) {
    try {
      const value = await work();
      return { content: [{ type: 'text' as const, text: JSON.stringify(value) }] };
    } catch (e) { return { content: [{ type: 'text' as const, text: publicError(e) }], isError: true }; }
  }
  const annotations = { openWorldHint: false, readOnlyHint: false, destructiveHint: false, idempotentHint: false };
  server.registerTool('open-workspace', {
    description: 'Create a dedicated iTerm2 GLM log-monitor window. Explicitly reuse a managed workspace with reuseWorkspaceId. Does not launch agents.',
    inputSchema: schemas.openWorkspace, annotations,
  }, input => result(() => monitor.openWorkspace(input)));
  server.registerTool('open-agent-pane', {
    description: 'Create a private generated agent log and isolated iTerm2 viewer pane. Client launches the agent independently exactly once; no commands or paths accepted. First pane reports splitDirection none.',
    inputSchema: schemas.openAgent, annotations,
  }, input => result(() => monitor.openAgent(input)));
  server.registerTool('close-agent-pane', {
    description: 'After the client observes agent completion, failure or cancellation, close only its managed viewer session. Does not terminate the agent. Last agent closes the workspace. Idempotent.',
    inputSchema: schemas.closeAgent, annotations: { ...annotations, idempotentHint: true, destructiveHint: true },
  }, input => result(() => monitor.closeAgent(input)));
  server.registerTool('list-agent-panes', {
    description: 'List managed workspace, window, agent and pane metadata; reconcile manually closed sessions. Never returns log contents or environment variables.',
    inputSchema: schemas.list, annotations: { ...annotations, readOnlyHint: true, idempotentHint: true },
  }, () => result(() => monitor.list()));
  server.registerTool('close-workspace', {
    description: 'Close only registered dedicated windows and viewers. Refuses closure if unrelated sessions were added. Leaves GLM processes and protected logs intact. Idempotent.',
    inputSchema: schemas.closeWorkspace, annotations: { ...annotations, idempotentHint: true, destructiveHint: true },
  }, input => result(() => monitor.closeWorkspace(input)));
  return server;
}

export async function startServer(config: Config = readConfig(), iterm: Iterm = new ItermClient(config.appleScriptTimeoutMs, undefined, config.minColumns, config.minRows)) {
  const logs = await LogManager.create(config.dataDir);
  const monitor = new Monitor(config, logs, iterm), server = createServer(monitor);
  let maintenanceBusy = false;
  const maintenance = setInterval(() => {
    if (maintenanceBusy) return;
    maintenanceBusy = true;
    void monitor.maintenance().catch(() => process.stderr.write('GLM monitor maintenance failed; active logs remain protected.\n')).finally(() => { maintenanceBusy = false; });
  }, config.maintenanceIntervalMs);
  maintenance.unref();
  let stopping: Promise<void> | undefined;
  const signalHandlers = new Map<NodeJS.Signals, () => void>();
  function stop(): Promise<void> {
    if (stopping) return stopping;
    clearInterval(maintenance);
    stopping = (async () => {
      const failures = await monitor.shutdown();
      if (failures.length) { process.stderr.write('GLM monitor could not safely close some dedicated windows; viewers have been stopped.\n'); process.exitCode = 1; }
      await server.close();
      process.stdin.off('end', onEnd);
      for (const [signal, handler] of signalHandlers) process.off(signal, handler);
      process.stdin.pause();
    })();
    return stopping;
  }
  const onEnd = () => { void stop().catch(() => { process.exitCode = 1; }); };
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) {
    const handler = () => { void stop().catch(() => { process.exitCode = 1; }); };
    signalHandlers.set(signal, handler); process.on(signal, handler);
  }
  process.stdin.once('end', onEnd);
  server.server.onclose = onEnd;
  server.server.onerror = () => { process.stderr.write('GLM monitor protocol error.\n'); };
  try { await server.connect(new StdioServerTransport(process.stdin, process.stdout, { maxBufferSize: 1024 * 1024 })); }
  catch (e) { await stop(); throw e; }
  return { server, monitor, stop };
}
