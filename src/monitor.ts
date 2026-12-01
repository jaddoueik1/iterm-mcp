import { randomUUID } from 'node:crypto';
import { setTimeout as pause } from 'node:timers/promises';
import type { z } from 'zod';
import type { Config } from './config.js';
import { Layout } from './iterm/layout-manager.js';
import { LogManager, type Control } from './logs/log-manager.js';
import { schemas, type CloseAgent, type Direction } from './security/input-validation.js';
import type { Iterm, SessionInfo, Target } from './types.js';

type PaneStatus = 'waiting' | 'active' | 'missing' | 'ownership_lost' | 'closing' | 'close_failed';
interface Pane extends Target {
  paneId: string; createdAt: string; splitDirection: Direction | 'none'; status: PaneStatus;
  agentId?: string; agentName?: string; taskDescription?: string; logFilePath?: string;
}
interface Window {
  windowId: string; panes: Map<string, Pane>; layout: Layout; status: 'active' | 'missing';
  observed: SessionInfo[]; hasUnmanaged: boolean; createdAt: string;
}
interface Workspace {
  workspaceId: string; workspaceName: string; windowId: string; createdAt: string;
  windows: Map<string, Window>; agents: Map<string, Pane>; usedIds: Set<string>;
  status: 'active' | 'close_failed';
}

export class Monitor {
  private workspaces = new Map<string, Workspace>();
  private pending: Promise<unknown> = Promise.resolve();
  private closeRequests = new Map<string, Promise<{ status: string }>>();
  private stopping = false;
  private shutdownPromise: Promise<string[]> | undefined;
  private stopDelays = new AbortController();
  private totalAgents = 0;
  private queued = 0;
  constructor(readonly config: Config, readonly logs: LogManager, private iterm: Iterm) {}

  private queue<T>(work: () => Promise<T>, shutdown = false): Promise<T> {
    if (this.queued >= 256 && !shutdown) return Promise.reject(new Error('Monitor request queue capacity reached'));
    this.queued++;
    const task = this.pending.then(work).finally(() => { this.queued--; });
    this.pending = task.catch(() => {});
    return task;
  }
  private accepting(): void { if (this.stopping) throw new Error('Monitor is shutting down'); }
  private workspace(id: string): Workspace {
    const w = this.workspaces.get(id);
    if (!w) throw new Error('Unknown workspace identifier');
    return w;
  }
  private control(workspaceId: string, p: Pane, phase: Control['phase']): Control {
    return {
      workspaceId, paneId: p.paneId, phase,
      ...(p.agentId === undefined ? {} : { agentId: p.agentId }),
      ...(p.agentName === undefined ? {} : { agentName: p.agentName }),
      ...(p.taskDescription === undefined ? {} : { taskDescription: p.taskDescription }),
    };
  }
  private async newWindow(workspaceId: string): Promise<Window> {
    const paneId = randomUUID(), owner = `${this.logs.instanceId}:${workspaceId}:${paneId}`;
    await this.logs.writeControl({ workspaceId, paneId, phase: 'waiting' });
    try {
      const command = this.iterm.command(this.logs.root, this.logs.instanceId, workspaceId, paneId);
      const result = await this.iterm.openWindow(owner, command);
      if (result.columns < this.config.minColumns || result.rows < this.config.minRows) {
        await this.logs.stopControl(workspaceId, paneId);
        await this.iterm.closePane({ ...result, owner });
        throw new Error('New monitoring window is smaller than the configured minimum pane dimensions');
      }
      const createdAt = new Date().toISOString();
      const p: Pane = { ...result, owner, paneId, createdAt, status: 'waiting', splitDirection: 'none' };
      return {
        windowId: result.windowId, panes: new Map([[paneId, p]]), layout: new Layout(paneId),
        status: 'active', hasUnmanaged: false, createdAt, observed: [{ ...result, owner }],
      };
    } catch (e) {
      // A timed-out Apple event may already have created a session. Stop its fixed helper;
      // never guess an ID or close a window that wasn't returned and registered.
      await this.logs.stopControl(workspaceId, paneId);
      throw e;
    }
  }
  async openWorkspace(raw: z.input<typeof schemas.openWorkspace>) {
    const input = schemas.openWorkspace.parse(raw);
    return this.queue(async () => {
      this.accepting();
      if (input.reuseWorkspaceId) {
        const w = this.workspace(input.reuseWorkspaceId);
        await this.reconcile(w);
        if (w.status !== 'active') throw new Error('Workspace closure must be retried');
        const window = [...w.windows.values()].find(x => x.status === 'active');
        if (!window) throw new Error('Workspace window is missing');
        return { workspaceId: w.workspaceId, windowId: window.windowId, status: 'reused' };
      }
      if (this.workspaces.size >= this.config.maxWorkspaces) throw new Error('Workspace limit reached');
      await this.logs.ensureCapacity(this.config.retentionDays, this.config.maxDiskBytes);
      const workspaceId = randomUUID(), window = await this.newWindow(workspaceId);
      const w: Workspace = {
        workspaceId, workspaceName: input.workspaceName ?? 'GLM agents', windowId: window.windowId,
        createdAt: new Date().toISOString(), windows: new Map([[window.windowId, window]]),
        agents: new Map(), usedIds: new Set(), status: 'active',
      };
      this.workspaces.set(workspaceId, w);
      return { workspaceId, windowId: window.windowId, status: 'created' };
    });
  }
  private async reconcile(w: Workspace): Promise<void> {
    for (const window of w.windows.values()) {
      const snapshot = await this.iterm.snapshot(window.windowId);
      window.observed = snapshot ?? [];
      window.status = snapshot === null ? 'missing' : 'active';
      window.hasUnmanaged = window.observed.some(s => ![...window.panes.values()].some(p => p.sessionId === s.sessionId && p.owner === s.owner));
      for (const p of window.panes.values()) {
        const actual = window.observed.find(s => s.sessionId === p.sessionId);
        if (!actual) {
          p.status = 'missing';
          window.layout.remove(p.paneId);
          window.panes.delete(p.paneId);
          await this.logs.stopControl(w.workspaceId, p.paneId);
        } else if (actual.owner !== p.owner) p.status = 'ownership_lost';
      }
    }
  }
  async openAgent(raw: z.input<typeof schemas.openAgent>) {
    const input = schemas.openAgent.parse(raw);
    return this.queue(async () => {
      this.accepting();
      const w = this.workspace(input.workspaceId);
      if (w.status !== 'active') throw new Error('Workspace closure must be retried');
      if (w.usedIds.has(input.agentId)) throw new Error('Duplicate agent identifier; use a new identifier for each execution');
      if (this.totalAgents >= this.config.maxTotalAgents) throw new Error('Total agent limit reached; restart monitor after orchestration');
      await this.reconcile(w);
      await this.logs.ensureCapacity(this.config.retentionDays, this.config.maxDiskBytes);
      let windows = [...w.windows.values()].filter(x => x.status === 'active' && !x.hasUnmanaged);
      let parent: Pane | undefined;
      if (input.parentAgentId !== undefined) {
        parent = w.agents.get(input.parentAgentId);
        if (!parent || parent.status !== 'active') throw new Error('Unknown or unavailable parent agent');
        windows = windows.filter(x => x.windowId === parent!.windowId);
      }
      let chosen: Window | undefined, plan: { parentPaneId: string; direction: Direction } | undefined;
      let placeholder: Pane | undefined;
      for (const window of windows) {
        if (window.panes.size >= this.config.maxPanesPerWindow && ![...window.panes.values()].some(p => p.status === 'waiting')) continue;
        placeholder = [...window.panes.values()].find(p => p.status === 'waiting');
        if (placeholder && !parent) {
          const actual = window.observed.find(s => s.sessionId === placeholder!.sessionId);
          if (actual && actual.owner === placeholder.owner && actual.columns >= this.config.minColumns && actual.rows >= this.config.minRows) { chosen = window; break; }
          placeholder = undefined;
          continue;
        }
        try {
          plan = window.layout.plan(input.splitDirection, parent?.paneId, (leaf, d) => {
            const p = window.panes.get(leaf.paneId);
            const actual = window.observed.find(s => s.sessionId === p?.sessionId);
            return p?.status === 'active' && actual !== undefined && actual.owner === p.owner &&
              actual.columns >= this.config.minColumns * (d === 'vertical' ? 2 : 1) &&
              actual.rows >= this.config.minRows * (d === 'horizontal' ? 2 : 1);
          });
          chosen = window; break;
        } catch { /* Try the next registered window, never the selected session. */ }
      }
      if (!chosen) {
        if (parent) throw new Error('Parent window has no suitable capacity for this split');
        if ([...w.windows.values()].filter(x => x.status === 'active').length >= this.config.maxWindowsPerWorkspace) throw new Error('Workspace window capacity limit reached');
        chosen = await this.newWindow(w.workspaceId);
        w.windows.set(chosen.windowId, chosen);
        placeholder = [...chosen.panes.values()][0];
        plan = undefined;
      }
      w.usedIds.add(input.agentId); this.totalAgents++;
      const logFilePath = await this.logs.createLog(w.workspaceId, input.agentId);
      const paneId = placeholder?.paneId ?? randomUUID();
      let p: Pane | undefined;
      try {
        if (placeholder) p = placeholder;
        else {
          const split = plan!;
          const target = chosen.panes.get(split.parentPaneId)!;
          const owner = `${this.logs.instanceId}:${w.workspaceId}:${paneId}`;
          await this.logs.writeControl({ workspaceId: w.workspaceId, paneId, phase: 'waiting' });
          const result = await this.iterm.split(target, owner, split.direction, this.iterm.command(this.logs.root, this.logs.instanceId, w.workspaceId, paneId));
          p = { ...result, owner, paneId, createdAt: new Date().toISOString(), status: 'waiting', splitDirection: split.direction };
          chosen.panes.set(paneId, p);
          chosen.layout.split(split.parentPaneId, paneId, split.direction);
        }
        Object.assign(p, { agentId: input.agentId, agentName: input.agentName, logFilePath, status: 'active', ...(input.taskDescription === undefined ? {} : { taskDescription: input.taskDescription }) });
        await this.logs.writeControl(this.control(w.workspaceId, p, 'active'));
        w.agents.set(input.agentId, p);
        return { paneId: p.paneId, sessionId: p.sessionId, logFilePath, splitDirection: p.splitDirection, status: 'created' };
      } catch (e) {
        await this.logs.stopControl(w.workspaceId, paneId);
        await this.logs.releaseLog(w.workspaceId, input.agentId);
        if (p) {
          p.status = 'close_failed';
          // Keep exact identities for a later workspace cleanup if native closure fails.
          try { await this.iterm.closePane(p); chosen.panes.delete(paneId); chosen.layout.remove(paneId); } catch { /* registered for retry */ }
        }
        throw e;
      }
    });
  }
  closeAgent(raw: z.input<typeof schemas.closeAgent>): Promise<{ status: string }> {
    const input: CloseAgent = schemas.closeAgent.parse(raw), key = `${input.workspaceId}/${input.agentId}`;
    const existing = this.closeRequests.get(key); if (existing) return existing;
    const task = this.queue(async () => {
      const w = this.workspaces.get(input.workspaceId), p = w?.agents.get(input.agentId);
      // Completion can still release a log after a workspace was explicitly closed.
      await this.logs.releaseLog(input.workspaceId, input.agentId);
      if (!w || !p) return undefined;
      await this.reconcile(w);
      if (p.status === 'ownership_lost') throw new Error('Managed session ownership mismatch');
      if (p.status !== 'missing') {
        p.status = 'closing';
        await this.logs.writeControl({ ...this.control(w.workspaceId, p, 'finished'), status: input.status, ...(input.exitCode === undefined ? {} : { exitCode: input.exitCode }) });
      }
      return { w, p };
    }).then(async item => {
      if (!item) return { status: 'already_closed' };
      if (input.delayMs && !this.stopDelays.signal.aborted) {
        try { await pause(input.delayMs, undefined, { signal: this.stopDelays.signal }); } catch (e) { if ((e as Error).name !== 'AbortError') throw e; }
      }
      return this.queue(async () => {
        const { w, p } = item;
        if (!this.workspaces.has(w.workspaceId) || !w.agents.has(input.agentId)) return { status: 'already_closed' };
        try {
          await this.logs.stopControl(w.workspaceId, p.paneId);
          if (p.status !== 'missing') await this.iterm.closePane(p);
        } catch (e) { p.status = 'close_failed'; throw e; }
        const window = w.windows.get(p.windowId);
        window?.panes.delete(p.paneId); window?.layout.remove(p.paneId);
        w.agents.delete(input.agentId);
        if (w.agents.size === 0) await this.closeWorkspaceInternal(w);
        return { status: 'closed' };
      });
    });
    const tracked = task.finally(() => this.closeRequests.delete(key));
    this.closeRequests.set(key, tracked);
    return tracked;
  }
  private async closeWorkspaceInternal(w: Workspace): Promise<void> {
    // Stop owned helpers even if a window is now unsafe to close. External GLM writers keep their leases.
    for (const window of w.windows.values()) for (const p of window.panes.values()) await this.logs.stopControl(w.workspaceId, p.paneId);
    try {
      await this.reconcile(w);
      if ([...w.windows.values()].some(x => x.hasUnmanaged)) throw new Error('Unrelated or unmanaged session in dedicated window; refusing window closure');
      for (const window of w.windows.values()) {
        if (window.status === 'active') await this.iterm.closeWindow(window.windowId, [...window.panes.values()]);
      }
      this.workspaces.delete(w.workspaceId);
    } catch (e) { w.status = 'close_failed'; throw e; }
  }
  async closeWorkspace(raw: z.input<typeof schemas.closeWorkspace>) {
    const input = schemas.closeWorkspace.parse(raw);
    return this.queue(async () => {
      const w = this.workspaces.get(input.workspaceId);
      if (!w) return { status: 'already_closed' };
      await this.closeWorkspaceInternal(w);
      return { status: 'closed' };
    });
  }
  async list() {
    return this.queue(async () => {
      for (const w of this.workspaces.values()) await this.reconcile(w);
      return { workspaces: [...this.workspaces.values()].map(w => ({
        workspaceId: w.workspaceId, workspaceName: w.workspaceName, windowId: w.windowId,
        createdAt: w.createdAt, status: w.status,
        windows: [...w.windows.values()].map(x => ({ windowId: x.windowId, createdAt: x.createdAt, status: x.status })),
        agents: [...w.agents.values()].map(p => ({
          agentId: p.agentId, agentName: p.agentName, paneId: p.paneId, sessionId: p.sessionId, windowId: p.windowId,
          createdAt: p.createdAt, splitDirection: p.splitDirection, status: p.status, logFilePath: p.logFilePath,
        })),
      })) };
    });
  }
  async maintenance(): Promise<void> {
    if (this.stopping) return;
    await this.queue(async () => {
      for (const w of this.workspaces.values()) await this.reconcile(w);
      await this.logs.cleanup(this.config.retentionDays, this.config.maxDiskBytes);
    });
  }
  shutdown(): Promise<string[]> {
    if (this.shutdownPromise) return this.shutdownPromise;
    this.stopping = true; this.stopDelays.abort();
    this.shutdownPromise = this.queue(async () => {
      const failures: string[] = [];
      for (const w of this.workspaces.values()) {
        try { await this.closeWorkspaceInternal(w); } catch { failures.push(w.workspaceId); }
      }
      await this.logs.dispose();
      return failures;
    }, true).then(async failures => { await Promise.allSettled([...this.closeRequests.values()]); return failures; });
    return this.shutdownPromise;
  }
}
