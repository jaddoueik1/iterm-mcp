# GLM Agent Monitor Implementation Plan

> **For agentic workers:** Use superpowers:executing-plans to implement this plan task-by-task. Track completion here.

**Goal:** Implement the user's complete secure local iTerm2 log monitor and Claude Code skill.

**Architecture:** Fixed AppleScript operations and a fixed Node log viewer, private generated log/control files, exact ownership checks, and a serialized registry with a deterministic split tree.

**Tech Stack:** Node.js 22+, TypeScript, official @modelcontextprotocol/sdk, Zod, Node test runner.

**Spec:** ../specs/2026-12-01-glm-agent-monitor-design.md and the user's detailed requirements.

## Global Constraints

- Exactly five monitoring tools, stdio only; no GLM launcher, generic execution, arbitrary paths, network, telemetry, or credential handling.
- 0700 directories and 0600 files; strict IDs; no symlink escapes; no active-log deletion.
- Fixed /usr/bin/osascript, argument arrays, bounded timeouts, minimal child environments.
- Exact IDs and ownership markers; no current/focused session fallback; preserve unrelated windows.

## Review Focus

- Creation timeout after an iTerm side effect: keep control state safe and fail closed without adopting unknown windows.
- Manual pane closure while the GLM writer remains alive: protect the log until explicit completion.
- Closing a workspace containing a manually added terminal: refuse to close unrelated sessions.
- Concurrent close/open and delayed close/shutdown: preserve consistent registry state and bound shutdown.
- Output split across UTF-8/ANSI chunks and slow terminals: bounded memory and no terminal-control injection.

## Tasks

- [x] 1. Write failing validation, layout, private filesystem, retention, and viewer tests; implement those modules and build setup. Verify with Node's test runner and TypeScript.
- [x] 2. Write failing registry/concurrency/ownership/resource/shutdown tests using a fake iTerm; implement the monitor and log leases. Verify all lifecycle paths.
- [x] 3. Write failing subprocess-boundary and MCP round-trip tests; implement fixed AppleScripts, client, stdio tools, shutdown handling, and opt-in native tests. Compile scripts on macOS when possible.
- [x] 4. Write README, SECURITY, configuration, reusable Claude skill, and orchestration examples. Verify the examples preserve output and execute a fake agent exactly once.
- [x] 5. Build, run all applicable tests, audit dependencies/licenses and subprocesses/network boundaries; independent final review and fix substantive findings.

## Execution notes

- The user explicitly requested a complete implementation with a detailed spec; proceed without an additional design approval cycle. No changes to the enclosing repository's branch/worktrees or unrelated files.
- Use an isolated temporary monitor directory for unit/native tests; do not write production state during implementation.
- Core modules were implemented after failing import tests; lifecycle, subprocess, viewer, stdio and output-mirroring suites followed the same failing-test-first sequence.
- Independent read-only review found a minimum-size bypass for initial/waiting panes and an ENOENT race in concurrent inactive-log cleanup. Both were reproduced by failing regression tests and fixed. The cleanup race was treated as a reliability requirement because concurrent server instances must not reject admissions merely because another instance deleted the same eligible file.
- Native tests exposed AppleScript's `tab` class shadowing its text constant, invalid `contents` dereferencing of window objects, and changing session lists during close animations. Explicit character separators, returned native object references, and bounded retries of read-only snapshots address these findings. Mutating operations are never retried automatically.
- Limits now include a 256-operation queue and explicit 1 MiB stdio input buffer. Initial windows and reused waiting panes obey configured character-size minimums.
- Final evidence: strict build and 41 ordinary tests pass; the live native suite passes on iTerm2 3.7.7; full and production npm audits report zero advisories; all 118 lockfile package licenses pass the offline check. See `docs/verification.md` for scope and remaining platform boundaries.
