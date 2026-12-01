import { chmod, cp, mkdir } from 'node:fs/promises';
await mkdir(new URL('../dist/iterm/scripts/', import.meta.url), { recursive: true });
await cp(new URL('../src/iterm/scripts/', import.meta.url), new URL('../dist/iterm/scripts/', import.meta.url), { recursive: true });
await chmod(new URL('../dist/index.js', import.meta.url), 0o755);
await chmod(new URL('../dist/watch.js', import.meta.url), 0o755);
