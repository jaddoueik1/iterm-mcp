# Verification record

Verified on 2026-12-01 in this checkout, using macOS, Node.js 25.9.0, npm 11.12.1 and iTerm2 3.7.7.

## Results

| Check | Result |
| --- | --- |
| `npm run build` | Passed with strict TypeScript checks; AppleScript assets copied into `dist` |
| `npm test` | 41 tests passed, zero failures or skips |
| `npm run test:macos` | One native suite passed, zero failures or skips; approximately 21 seconds |
| `/usr/bin/osacompile ... src/iterm/scripts/monitor.applescript` | Fixed script compiled against the installed iTerm2 scripting dictionary; final native execution also recompiles/executes it |
| `npm run audit:licenses` | All 118 lockfile packages have npm registry URLs, integrity hashes and reviewed permissive licenses: 87 MIT, 21 Apache-2.0, 7 ISC, 2 BSD-3-Clause, 1 BSD-2-Clause |
| `npm audit --omit=dev --json` | Zero reported vulnerabilities |
| `npm audit --json` | Zero reported vulnerabilities, including build dependencies |
| `npm ls --all --omit=dev` | Dependency tree resolved; SDK's optional `@cfworker/json-schema` peer is absent and is not used by this server |
| `claude mcp add --help` | Installed Claude Code CLI confirms the documented stdio registration syntax |
| `git diff --check -- .` | No whitespace errors in tracked changes; new source was also checked by compilation and tests |

## Coverage and security review

Platform-independent tests exercise strict schemas; workspace IDs; duplicate agents; malicious names, descriptions and identifiers; traversal, symlink and hard-link rejection; private permissions; deterministic splits; concurrent creation/closure; window/pane/queue limits; manual pane/window closure; missing/incorrect ownership; AppleScript failure/timeout handling; inactive retention across concurrent instances; active and orphaned log protection; automatic workspace closure; delayed close interruption; graceful EOF and signal shutdown; bounded ANSI/UTF-8 log streaming; and failure-open output mirroring.

A real official-SDK stdio client exercised all five tools, including a four-agent workflow and strict unknown-key rejection, with common HTTP, socket, DNS, TLS and fetch entry points configured to throw on use. Source scans found no network imports/calls, dynamic execution, shell execution, focused-session targets, terminal `write text`, or generic command interface in runtime code. These checks establish behavior on the exercised paths; they are not a kernel-level egress sandbox.

Every runtime subprocess path was reviewed. Only `src/iterm/iterm-client.ts` imports `child_process`. It invokes `/usr/bin/osascript` with the fixed script path, an action allowlist and argument arrays; `shell: false`, a finite timeout, a 64 KiB output bound, and only HOME/PATH/LANG are supplied. iTerm2's fixed initial command uses `/usr/bin/env -i`, the absolute running Node executable, the built viewer path and generated UUIDs. No agent labels enter that command. No runtime GLM launch or GLM termination path exists. The output-mirroring example has no process-launch capability.

An independent read-only review found an initial-pane minimum-size bypass and a concurrent retention deletion race. Failing regression tests reproduced both. The final implementation enforces minimums for newly created and reused waiting panes and treats a concurrently deleted inactive file as already removed. Further regression tests cover a bounded request queue and transient session-list changes during native closure animations.

## Native evidence

The live suite created only new UUID-owned dedicated test workspaces under private temporary data roots. It verified:

- The first agent reused the initial native session.
- Four agents returned distinct native IDs, displayed their own synthetic headers and newly appended colored output, and formed a balanced 2×2 layout by actual character dimensions.
- Shell/AppleScript punctuation in descriptions displayed as data without creating the synthetic injection target.
- A fifth agent created a second dedicated window.
- Actual horizontal and vertical overrides split the explicitly selected managed parent.
- Individual agent closure automatically closed the workspace after the final completion; explicit whole-workspace closure also removed its window after iTerm2's asynchronous close animation.

Only synthetic contents from exact test-owned sessions were read by the test-only observer. Production scripts never read terminal contents. No unrelated user terminal contents were inspected, and closure operations targeted only the test's recorded window/session identities and ownership markers.

Native testing exposed and corrected two AppleScript details that mocks cannot establish: the application `tab` class shadows the standard text separator inside a tell block, and `contents` is not a valid way to dereference these window references. It also established that native session lists can change while a window is closing, so read-only snapshots have bounded retries. Mutations are never automatically retried.

## Limits of this verification

- Real GLM processes, provider credentials and external execution mechanisms were not invoked. The repository was empty, so there was no existing GLM launcher to integrate directly. The reusable Claude Code skill supplies lifecycle instructions; the client-side mirror was verified with one fake process, preserving stdout, stderr and exit code 7, with a launch counter of exactly one.
- No Claude Code account configuration was written. The exact registration and skill installation commands are in the README.
- Native testing covered the installed iTerm2 3.7.7 and its current default profile. Other iTerm2 versions, profiles, macOS permission-denied states and supported Node 22 runtime were not exercised natively; error/timeout/ownership branches use controlled unit mocks.
- Disk limits govern admission and inactive cleanup. Independent writers can exceed the configured budget. Active leases left after monitor loss remain protected until their writers are confirmed stopped; this is intentional preservation, not automatic crash recovery.
- The monitor does not isolate a malicious process running as the same OS user, or override iTerm2's own trusted profile integrations/triggers. These boundaries are documented in SECURITY.md.

## npm distribution verification

The package was subsequently prepared for public distribution without changing runtime behavior. The ordinary 41-test suite passed again. `npm run test:package` built a real `.tgz`, checked its public-file allowlist and executable mode, installed it under a clean temporary prefix with install scripts disabled and dev dependencies omitted, and connected an official MCP client to its installed binary from outside the source checkout. All five tools were listed and the empty-workspace metadata response was correct; compiled AppleScript/viewer/skill assets were present. This package smoke test passed.

The lockfile audit still reports 118 permissively licensed packages and npm's full advisory audit reports zero vulnerabilities. Official checkout/setup-node Actions use verified immutable commit hashes and MIT licenses. An independent read-only distribution review reported no Critical or Important findings; its documentation-link finding was corrected before release.

The initial source and workflows were pushed to `jaddoueik1/iterm-mcp`; annotated tag `v1.0.0` identifies commit `280a332`. Hosted release jobs did not start, so no hosted CI success is claimed. The locally built and tested npm tarball was uploaded directly to the public [v1.0.0 release](https://github.com/jaddoueik1/iterm-mcp/releases/tag/v1.0.0), without moving/reusing the tag.

The actual public download URL was then exercised using `npx --yes --ignore-scripts` from outside the checkout. An official MCP client successfully connected, listed all five tools and received empty-workspace metadata. No agent or iTerm2 window was launched during that published-package check. The 29,969-byte uploaded asset's SHA-256 matches the local tarball:

```text
5d4f40a1971218baad6e7933b81e18562a1f6e5eb52db32d9b94e5208960e61a
```

npmjs.com publication requires separately configured npm authorization; no local npm login or repository NPM_TOKEN was configured. The published GitHub Release `.tgz` is an npm-compatible distribution independent of npmjs account credentials. The included workflows remain available once hosted execution and npm authorization are enabled.

## Readable logs, v1.1.0

The presentation enhancement adds colored agent/task headers; timestamped text; role/severity labels; JSON/JSONL/SSE decoding; text/thought/tool-input delta coalescing; indented tool arguments and generic JSON; and final elapsed/record/byte summaries. Original log bytes and existing orchestration consumers remain unchanged. JSON decoding precedes the terminal-control filter. Pending records, detail depth/node count, and formatted writes are bounded; JSON-looking prompts have a bounded idle fallback. Multiple completion choices retain their indexed representation instead of mixing output. MCP identity now reads the version from its fixed packaged metadata file.

Verification: the strict build and **61 ordinary tests** passed; the real clean npm-install smoke test passed with MCP version 1.1.0; the final native iTerm2 suite passed with plain/JSON output, actual 2×2 geometry, spillover, explicit splits and cleanup. The dependency/license set remains unchanged and its offline audit passed. Independent review findings were reproduced by failing regression tests and fixed before release.

One earlier native attempt failed `Dedicated window disappears after native closure animation` at the existing four-second close assertion. Its exact test session was missing when inspected afterward, and the final native rerun passed without changing closure code, test close timeouts or iTerm2 preferences. This is recorded as native close-timing variability; no hosted CI success or real GLM execution is claimed.

Published [v1.1.0](https://github.com/jaddoueik1/iterm-mcp/releases/tag/v1.1.0) identifies commit `c11ca66`. Because its hosted job did not start, the locally tested 35,552-byte tarball was uploaded directly. GitHub's asset SHA-256 matches the local package: `e0b39ccff22d4fd388211ab3dcdd27b656b052658005f333b3837fa70af4ac0b`. The public URL was then executed through `npx --yes --ignore-scripts` from outside the checkout; an official MCP client verified server version 1.1.0, all five tools, and empty-workspace metadata. No GLM agents or additional iTerm2 windows were opened for that published-package smoke test.
