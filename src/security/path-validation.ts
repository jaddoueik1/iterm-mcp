import { constants } from 'node:fs';
import { lstat, mkdir, open, realpath } from 'node:fs/promises';
import type { FileHandle } from 'node:fs/promises';
import { dirname, isAbsolute, parse, relative, resolve, sep } from 'node:path';

export function contained(root: string, path: string): string {
  const rel = relative(root, path);
  if (!isAbsolute(path) || rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) throw new Error('Unsafe managed path');
  return path;
}
export function isMissing(error: unknown): boolean { return (error as NodeJS.ErrnoException)?.code === 'ENOENT'; }

export async function noSymlinkAncestors(path: string): Promise<void> {
  const absolute = resolve(path), root = parse(absolute).root;
  let current = root;
  for (const part of absolute.slice(root.length).split(sep).filter(Boolean)) {
    current = resolve(current, part);
    const s = await lstat(current);
    if (s.isSymbolicLink() || !s.isDirectory()) throw new Error('Unsafe directory ancestry');
  }
}
export async function privateDirectory(path: string, create = false): Promise<void> {
  if (create) {
    await noSymlinkAncestors(dirname(path));
    try { await mkdir(path, { mode: 0o700 }); } catch (e) { if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e; }
  }
  await noSymlinkAncestors(path);
  const s = await lstat(path);
  if (s.uid !== process.getuid?.() || (s.mode & 0o077) !== 0) throw new Error('Managed directory must be owned by this user with mode 0700');
  if (await realpath(path) !== resolve(path)) throw new Error('Unsafe managed directory');
}
export async function safeFile(path: string, flags = constants.O_RDONLY): Promise<FileHandle> {
  const handle = await open(path, flags | constants.O_NOFOLLOW | constants.O_NONBLOCK, 0o600);
  try {
    const s = await handle.stat();
    if (!s.isFile() || s.nlink !== 1 || s.uid !== process.getuid?.() || (s.mode & 0o077) !== 0) throw new Error('Unsafe managed file');
    return handle;
  } catch (e) { await handle.close(); throw e; }
}
export async function readJson(path: string, limit = 1024 * 1024): Promise<unknown> {
  const f = await safeFile(path);
  try {
    if ((await f.stat()).size > limit) throw new Error('Managed metadata is too large');
    // Bound reads even if the file grows after stat.
    const buffer = Buffer.alloc(limit + 1);
    const { bytesRead } = await f.read(buffer, 0, buffer.length, 0);
    if (bytesRead > limit) throw new Error('Managed metadata is too large');
    return JSON.parse(buffer.subarray(0, bytesRead).toString('utf8'));
  } finally { await f.close(); }
}
