// Development/CI guard. Values from GitHub event metadata are compared as data.
import { readFile } from 'node:fs/promises';
const pkg = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));
const tag = process.env.RELEASE_TAG;
if (process.env.GITHUB_ACTIONS === 'true' && process.env.GITHUB_REF_TYPE !== 'tag') throw new Error('Publishing must run on a version tag');
if (!/^\d+\.\d+\.\d+$/.test(pkg.version) || tag !== `v${pkg.version}`) throw new Error('Release tag must exactly match the stable package.json version');
console.log(`Release tag matches ${pkg.name}@${pkg.version}`);
