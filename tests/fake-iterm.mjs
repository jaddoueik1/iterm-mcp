import { randomUUID } from 'node:crypto';

export class FakeIterm {
  windows = new Map(); calls = []; nextWindow = 100; fail = undefined; busy = 0; peakBusy = 0;
  async operation(name) {
    this.calls.push(name); this.busy++; this.peakBusy = Math.max(this.peakBusy, this.busy);
    await new Promise(resolve => setTimeout(resolve, 1)); this.busy--;
    if (this.fail === name) throw new Error('AppleScript operation failed');
  }
  async openWindow(owner, command) {
    await this.operation('openWindow');
    const windowId = String(this.nextWindow++), sessionId = randomUUID();
    this.windows.set(windowId, [{ sessionId, owner, columns: 160, rows: 48 }]);
    return { windowId, sessionId, columns: 160, rows: 48 };
  }
  async snapshot(windowId) { await this.operation('snapshot'); return this.windows.get(windowId)?.map(x => ({ ...x })) ?? null; }
  async split(target, owner, direction, command) {
    await this.operation('split');
    const sessions = this.windows.get(target.windowId);
    const parent = sessions?.find(x => x.sessionId === target.sessionId && x.owner === target.owner);
    if (!parent) throw new Error('Managed session missing or ownership mismatch');
    if (direction === 'vertical') parent.columns = Math.floor(parent.columns / 2);
    else parent.rows = Math.floor(parent.rows / 2);
    const child = { ...parent, owner, sessionId: randomUUID() }; sessions.push(child);
    return { ...child, windowId: target.windowId };
  }
  async closePane(target) {
    await this.operation('closePane');
    const sessions = this.windows.get(target.windowId); if (!sessions) return;
    const pane = sessions.find(x => x.sessionId === target.sessionId); if (!pane) return;
    if (pane.owner !== target.owner) throw new Error('Ownership mismatch');
    sessions.splice(sessions.indexOf(pane), 1);
    if (!sessions.length) this.windows.delete(target.windowId);
  }
  async closeWindow(windowId, expected) {
    await this.operation('closeWindow');
    const sessions = this.windows.get(windowId); if (!sessions) return;
    if (sessions.some(x => !expected.some(t => t.sessionId === x.sessionId && t.owner === x.owner))) throw new Error('Unrelated session in managed window');
    this.windows.delete(windowId);
  }
  command() { return 'fixed-viewer-command'; }
}
