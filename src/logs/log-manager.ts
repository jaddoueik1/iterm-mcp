import { constants } from 'node:fs';
import { lstat, readdir, rename, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { agentId, uuid } from '../security/input-validation.js';
import { contained, isMissing, privateDirectory, readJson, safeFile } from '../security/path-validation.js';

const leaseSchema = z.strictObject({
  instanceId: uuid, activeLogs: z.array(z.strictObject({ workspaceId: uuid, agentId })).max(100000),
});
export interface Control {
  phase: 'waiting' | 'active' | 'finished' | 'stopped';
  workspaceId: string; paneId: string; agentId?: string; agentName?: string;
  taskDescription?: string; status?: 'completed' | 'failed' | 'cancelled'; exitCode?: number;
}

export class LogManager {
  readonly instanceId = randomUUID();
  readonly instanceDir: string;
  private protectedLogs = new Map<string, { workspaceId: string; agentId: string }>();
  private pending: Promise<void> = Promise.resolve();
  private heartbeat: NodeJS.Timeout | undefined;
  private constructor(readonly root: string) { this.instanceDir = join(root, 'state', this.instanceId); }

  static async create(root: string): Promise<LogManager> {
    const manager = new LogManager(root);
    await privateDirectory(root, true);
    await privateDirectory(join(root, 'logs'), true);
    await privateDirectory(join(root, 'state'), true);
    await privateDirectory(manager.instanceDir, true);
    await privateDirectory(join(manager.instanceDir, 'panes'), true);
    await manager.updateLease();
    manager.heartbeat = setInterval(() => { void manager.updateLease().catch(() => { /* viewers stop on stale heartbeat */ }); }, 2000);
    manager.heartbeat.unref();
    return manager;
  }
  private async check(): Promise<void> {
    await privateDirectory(this.root);
    await privateDirectory(join(this.root, 'logs'));
    await privateDirectory(join(this.root, 'state'));
    await privateDirectory(this.instanceDir);
  }
  private async atomicJson(path: string, value: unknown): Promise<void> {
    contained(this.instanceDir, path);
    await privateDirectory(this.root);
    await privateDirectory(join(this.root, 'state'));
    await privateDirectory(this.instanceDir);
    const parent = path.endsWith('lease.json') ? this.instanceDir : join(this.instanceDir, 'panes');
    await privateDirectory(parent);
    try { const existing = await safeFile(path); await existing.close(); } catch (e) { if (!isMissing(e)) throw e; }
    const temp = join(parent, `${randomUUID()}.tmp`);
    const f = await safeFile(temp, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL);
    try { await f.writeFile(JSON.stringify(value)); } finally { await f.close(); }
    try { await rename(temp, path); } catch (e) { await unlink(temp).catch(() => {}); throw e; }
  }
  private updateLease(): Promise<void> {
    const task = this.pending.then(() => this.atomicJson(join(this.instanceDir, 'lease.json'), {
      instanceId: this.instanceId, activeLogs: [...this.protectedLogs.values()],
    }));
    this.pending = task.catch(() => {});
    return task;
  }
  async createLog(workspaceId: string, id: string): Promise<string> {
    uuid.parse(workspaceId); agentId.parse(id);
    await this.check();
    const dir = contained(this.root, join(this.root, 'logs', workspaceId));
    await privateDirectory(dir, true);
    const path = join(dir, `${id}.log`), key = `${workspaceId}/${id}`;
    if (this.protectedLogs.has(key)) throw new Error('Duplicate agent log');
    this.protectedLogs.set(key, { workspaceId, agentId: id });
    await this.updateLease();
    try {
      const f = await safeFile(path, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL);
      await f.close();
      return path;
    } catch (e) { this.protectedLogs.delete(key); await this.updateLease(); throw e; }
  }
  async releaseLog(workspaceId: string, id: string): Promise<void> {
    uuid.parse(workspaceId); agentId.parse(id);
    this.protectedLogs.delete(`${workspaceId}/${id}`);
    await this.updateLease();
  }
  async writeControl(control: Control): Promise<void> {
    uuid.parse(control.paneId); uuid.parse(control.workspaceId);
    if (control.agentId !== undefined) agentId.parse(control.agentId);
    await this.atomicJson(join(this.instanceDir, 'panes', `${control.paneId}.json`), control);
  }
  async stopControl(workspaceId: string, paneId: string): Promise<void> {
    await this.writeControl({ workspaceId, paneId, phase: 'stopped' });
  }
  private async protectedKeys(): Promise<Set<string>> {
    const keys = new Set<string>();
    await privateDirectory(join(this.root, 'state'));
    for (const entry of await readdir(join(this.root, 'state'), { withFileTypes: true })) {
      if (!uuid.safeParse(entry.name).success) continue;
      const dir = join(this.root, 'state', entry.name);
      await privateDirectory(dir);
      try {
        const lease = leaseSchema.parse(await readJson(join(dir, 'lease.json'), 16 * 1024 * 1024));
        if (lease.instanceId !== entry.name) throw new Error('Unsafe lease identity');
        for (const item of lease.activeLogs) keys.add(`${item.workspaceId}/${item.agentId}`);
      } catch (e) { if (!isMissing(e)) throw e; }
    }
    return keys;
  }
  async cleanup(retentionDays: number, maxDiskBytes: number): Promise<number> {
    await this.check();
    const files: { path: string; key: string; size: number; mtime: number; ino: number }[] = [];
    for (const dir of await readdir(join(this.root, 'logs'), { withFileTypes: true })) {
      if (!uuid.safeParse(dir.name).success) continue;
      const path = join(this.root, 'logs', dir.name);
      await privateDirectory(path);
      for (const entry of await readdir(path, { withFileTypes: true })) {
        if (!entry.name.endsWith('.log') || !agentId.safeParse(entry.name.slice(0, -4)).success) continue;
        const full = join(path, entry.name);
        // Symlinks/foreign files are never followed or deleted, and stop admission safely.
        let f;
        try { f = await safeFile(full); } catch (e) { if (isMissing(e)) continue; throw e; }
        const s = await f.stat(); await f.close();
        files.push({ path: full, key: `${dir.name}/${entry.name.slice(0, -4)}`, size: s.size, mtime: s.mtimeMs, ino: s.ino });
        if (files.length > 100000) throw new Error('Managed log file count exceeded');
      }
    }
    // Scan leases after candidates: newly created files have already been protected.
    const protectedKeys = await this.protectedKeys();
    let total = files.reduce((n, f) => n + f.size, 0);
    const cutoff = Date.now() - retentionDays * 86400000;
    files.sort((a, b) => a.mtime - b.mtime);
    for (const file of files) {
      if (protectedKeys.has(file.key) || (file.mtime >= cutoff && total < maxDiskBytes)) continue;
      const s = await lstat(file.path).catch(e => { if (isMissing(e)) return undefined; throw e; });
      if (!s || !s.isFile() || s.nlink !== 1 || s.ino !== file.ino) continue;
      try { await unlink(file.path); } catch (e) { if (!isMissing(e)) throw e; }
      total -= file.size;
    }
    return total;
  }
  async ensureCapacity(retentionDays: number, maxDiskBytes: number): Promise<void> {
    if (await this.cleanup(retentionDays, maxDiskBytes) >= maxDiskBytes) throw new Error('Managed log disk limit reached; active logs are protected');
  }
  async dispose(): Promise<void> {
    if (this.heartbeat) clearInterval(this.heartbeat);
    this.heartbeat = undefined;
    await this.pending;
    // Retain leases for external writers: monitor shutdown does not end a GLM process.
  }
}
