import { homedir } from 'node:os';
import { isAbsolute, join } from 'node:path';

export interface Config {
  dataDir: string; retentionDays: number; maxDiskBytes: number; maxWorkspaces: number;
  maxPanesPerWindow: number; maxWindowsPerWorkspace: number; maxTotalAgents: number;
  minColumns: number; minRows: number; appleScriptTimeoutMs: number; maintenanceIntervalMs: number;
}
export function readConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const number = (key: string, fallback: number, min: number, max: number): number => {
    const value = env[`GLM_MONITOR_${key}`];
    const n = value === undefined ? fallback : Number(value);
    if (!Number.isSafeInteger(n) || n < min || n > max || value === '') throw new Error(`Invalid configuration: GLM_MONITOR_${key}`);
    return n;
  };
  const dataDir = env.GLM_MONITOR_DATA_DIR ?? join(homedir(), '.glm-agent-monitor');
  if (!isAbsolute(dataDir) || /[\x00-\x1f\x7f]/.test(dataDir)) throw new Error('GLM_MONITOR_DATA_DIR must be an absolute local path');
  return {
    dataDir, retentionDays: number('RETENTION_DAYS', 7, 1, 3650),
    maxDiskBytes: number('MAX_DISK_BYTES', 1024 ** 3, 1024, Number.MAX_SAFE_INTEGER),
    maxWorkspaces: number('MAX_WORKSPACES', 8, 1, 64),
    maxPanesPerWindow: number('MAX_PANES_PER_WINDOW', 4, 1, 32),
    maxWindowsPerWorkspace: number('MAX_WINDOWS_PER_WORKSPACE', 4, 1, 16),
    maxTotalAgents: number('MAX_TOTAL_AGENTS', 4096, 1, 100000),
    minColumns: number('MIN_COLUMNS', 30, 10, 200), minRows: number('MIN_ROWS', 6, 3, 100),
    appleScriptTimeoutMs: number('APPLESCRIPT_TIMEOUT_MS', 10000, 100, 60000),
    maintenanceIntervalMs: number('MAINTENANCE_INTERVAL_MS', 10000, 1000, 300000),
  };
}
