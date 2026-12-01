# Security model

## Boundary and trusted components

This is a local visualization server for a trusted orchestrator. It defends against malformed MCP requests, command/AppleScript injection, path traversal, unsafe file types, accidental cross-session operations, concurrent lifecycle races, retention mistakes and bounded resource exhaustion. Agent output and all MCP labels are treated as untrusted data.

The local OS account, root, Node, installed dependencies, build directory and iTerm2 application/profile are trusted. This is not a sandbox against malicious software already executing as the same user or a hostile MCP client allowed to close its own managed sessions. A process with the owner's rights can rewrite the program, race parent-directory path checks, edit ownership markers or change logs. `O_NOFOLLOW`, descriptor validation, exclusive creation and ancestor checks do not provide Linux-style `openat2` guarantees against a hostile same-user directory swap on macOS.

## Restricted execution

Only five stdio tools are registered: open-workspace, open-agent-pane, close-agent-pane, list-agent-panes and close-workspace. None accepts a command, script, executable, arbitrary path or process ID. There is no shell tool, generic filesystem API, remote transport, server socket, downloaded code loader, credential collector or auto-update facility. GLM agents are never started or killed by the monitor. An exited viewer is not evidence of GLM process completion.

The only subprocess directly spawned by the server is `/usr/bin/osascript`, using `execFile` with argument arrays, `shell: false`, a finite timeout, SIGKILL for that child on timeout and a 64 KiB output bound. It receives one fixed checked-in AppleScript file. Inputs are argument values, never source substitutions. There is no `exec`, `eval`, `Function`, or `do shell script` path.

iTerm2 starts one fixed Node viewer as the initial command of each created session. The command consists solely of fixed executable/helper paths, local configuration paths and generated UUIDs, quoted as individual POSIX arguments. Agent names/descriptions never enter it; they arrive through private JSON control files. No command is typed into an existing shell. `/usr/bin/env -i` clears the viewer environment, including NODE_OPTIONS and credentials. osascript receives only HOME, PATH and LANG; viewers additionally receive TERM. Environment variables are neither enumerated nor returned by tools.

## Session isolation and Automation

The monitor always creates its own windows and records actual iTerm2 window/session IDs plus a random server/workspace/pane ownership marker. Every native mutation checks exact window containment and the marker. Operations never use the current/focused session as a fallback. Snapshot operations read only session IDs, ownership markers and dimensions in an exact managed window, not terminal contents. Whole-window closure validates every contained session and refuses windows containing unregistered tabs/panes. Manual closure becomes missing metadata and cannot redirect operations elsewhere.

macOS Automation permission can allow the hosting application broad access to iTerm2. The OS does not restrict that permission to these five tools; the fixed application code provides that restriction. Keep the code and installed runtime trustworthy. No Accessibility or Python API permission is required. A close confirmation may cause a bounded timeout. An Apple event may complete after timeout; unknown returned identities are never inferred from focus, and the viewer's private control is stopped. An untracked exited pane may require manual closure. Restarted servers deliberately do not adopt existing windows.

## Files and log protection

Logs exist only at the generated root `logs/<workspace UUID>/<allowlisted agent ID>.log`; the default root is `~/.glm-agent-monitor`. Control and heartbeat files live under `state/<instance UUID>`. Directories must be owned by this user with no group/other access (`0700` on creation); files use `0600`. Identifiers are validated, new logs are exclusively created, symbolic-link ancestry and file symlinks are rejected, and opened descriptors must be regular owner-only files with one hard link. Nonblocking opens prevent special-file open hangs. No client-supplied log path is accepted.

The viewer reads at most 16 KiB of log data at a time with backpressure; it does not load whole logs. Its presentation formatter bounds pending records to 256 Ki characters, streams larger lines as text, and limits JSON detail depth/node count, envelope recursion and indentation amplification (64 Ki characters before compact fallback or a display-limit notice). Compact previews and a maximum of 512 bounded tool/result correlations keep normal structured output bounded. It decodes common structured event envelopes and joins streamed text; the final terminal-control filter runs after decoding so JSON-escaped OSC/DCS cannot become terminal actions. Colored labels and status frames use only fixed SGR sequences. UTF-8 and source SGR formatting survive chunk boundaries, including partial prompts and multiline plain output. Source logs are preserved verbatim, so treat them as untrusted when opening them elsewhere. A trusted iTerm2 profile is still necessary: its own triggers or plugins may act on ordinary printable output.

The separate `glm-watch` CLI is a local shell-invoked read-only companion, never an MCP tool or server import. Its user-selected path may resolve a symlink such as the producer's latest-log alias, but the opened descriptor must be an owned regular file. It never changes producer permissions, writes/truncates a log, starts subprocesses or signals the producer. File selection here does not relax managed MCP log ancestry/permission checks. Signal handlers stop only this viewer; no GLM process ID is accepted. No launchers or background services are installed by npm lifecycle hooks.

No tool returns log content. Metadata responses expose generated paths and human-readable names to the authorized local MCP client. Never put secrets in names or descriptions. iTerm2 scrollback, its optional session logging, user backups, filesystem snapshots and other software reading files as the same owner are outside the protection of Unix file modes.

## Retention and resource limits

Workspace, window, pane, total-registration, delay, message-buffer, metadata-size and subprocess-output limits bound the normal operating surface. Conflicting operations share a serialization queue; completion delays do not block unrelated opens. Private leases protect active logs across monitor instances. Manual pane closure does not imply the external writer stopped. `close-agent-pane` is the orchestrator's explicit report that its GLM process has ended; only then is that log eligible for retention cleanup.

Inactive logs expire after seven days by default and can be reclaimed earlier under disk pressure. Active logs are never deleted/truncated. Admission is refused when protected logs consume the configured budget. This is not a hard disk quota: an independent GLM writer can exceed the budget. Configure a filesystem quota or limits in the existing writer if necessary. Per-process workspace limits do not impose a global quota across unrelated Claude Code instances.

Shutdown or workspace closure does not prove GLM ended, so their active leases remain. Orphaned active leases after a crash are preserved indefinitely rather than guessing whether the process is alive. The owner must confirm those writers stopped before removing old leases. Normal explicit completion releases them. This conservative policy can eventually block admission, favoring preservation over silent active-log deletion.

The fixed viewer stops on its stopped control state, a missing/unsafe file, an output stall, or a stale heartbeat (about 15 seconds). Graceful EOF/signals drain operations and attempt verified closure; forced termination cannot guarantee OS window cleanup. No unrelated processes are signaled. No daemon, launch agent or hidden service is installed.

## Dependencies and network behavior

Direct runtime dependencies are the official MCP SDK and Zod (MIT); TypeScript is Apache-2.0 and Node types are MIT. Exact versions, transitive URLs and integrity hashes are recorded in `package-lock.json`. `npm ci --ignore-scripts` disables package lifecycle scripts. Run `npm run audit:licenses`, `npm audit`, and review lockfile changes before updating. Preserve upstream LICENSE/NOTICE files with redistributed dependencies. The SDK includes remote-transport libraries transitively; this application imports only its server core and stdio transport and never initializes remote transports or auth providers.

Runtime code has no HTTP/WebSocket server, network request, DNS lookup, telemetry, analytics, remote logging, update check or external upload. Tests deny common network entry points during actual stdio operations and statically check the runtime source. These checks cover the exercised paths, not a kernel-level egress sandbox; dependency/runtime compromise is outside the threat model.

Installing dependencies, invoking npx to download a pinned package before startup, and running npm's security audit use external registries as explicit installation/development operations. The prebuilt npm tarball uses an explicit public-file allowlist, includes an executable entrypoint and fixed viewer/AppleScript assets, excludes private logs/state/configuration, and has no install or postinstall hooks. Runtime imports are unchanged by packaging.

GitHub publishing workflows run only for versioned releases or explicit manual invocation on version tags. They compare the tag with package.json, verify main-branch ancestry, and test before distribution. The npm publisher requests an OIDC token only within its publishing job; alternatively, its scoped NPM_TOKEN is supplied only to the publish step. Neither credential is packaged or available to the monitor. All third-party Actions are pinned official MIT-licensed checkout/setup-node actions. No runtime dependency was added for packaging.

Claude Code and your independently configured GLM mechanism may communicate with external services and receive credentials; those actions occur outside this monitor. The server never forwards their environment or uploads their logs.

Report security issues to the repository owner privately. Include a minimal reproduction without credentials or real agent log contents.
