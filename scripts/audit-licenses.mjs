// Development-only, offline lockfile audit. Never invoked by the MCP server.
import { readFile } from 'node:fs/promises';
const lock = JSON.parse(await readFile(new URL('../package-lock.json', import.meta.url), 'utf8'));
const allowed = new Set(['MIT', 'Apache-2.0', 'BSD-2-Clause', 'BSD-3-Clause', 'ISC', 'Unlicense', 'CC0-1.0']);
const licenses = new Map();
let count = 0;
for (const [path, pkg] of Object.entries(lock.packages)) {
  if (!path) continue;
  if (!pkg.integrity || !pkg.resolved?.startsWith('https://registry.npmjs.org/')) throw new Error(`Unpinned registry package: ${path}`);
  // OR permits the listed permissive option. AND requires every listed license.
  const alternatives = (pkg.license ?? '').replace(/[()]/g, '').split(/ OR /);
  if (!alternatives.some(option => option.split(/ AND /).every(license => allowed.has(license)))) throw new Error(`Unreviewed license: ${path}: ${pkg.license}`);
  licenses.set(pkg.license, (licenses.get(pkg.license) ?? 0) + 1); count++;
}
console.log(`${count} lockfile packages have integrity hashes, npm registry URLs and reviewed permissive licenses.`);
for (const [license, amount] of [...licenses].sort()) console.log(`${license}: ${amount}`);
