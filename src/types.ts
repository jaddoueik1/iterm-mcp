import type { Direction } from './security/input-validation.js';

export interface Target { windowId: string; sessionId: string; owner: string }
export interface SessionInfo { sessionId: string; owner: string; columns: number; rows: number }
export interface CreatedSession { windowId: string; sessionId: string; columns: number; rows: number }
export interface Iterm {
  command(root: string, instanceId: string, workspaceId: string, paneId: string): string;
  openWindow(owner: string, command: string): Promise<CreatedSession>;
  snapshot(windowId: string): Promise<SessionInfo[] | null>;
  split(target: Target, owner: string, direction: Direction, command: string): Promise<CreatedSession>;
  closePane(target: Target): Promise<void>;
  closeWindow(windowId: string, expected: Target[]): Promise<void>;
}
