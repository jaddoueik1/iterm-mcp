# GLM agent log monitor

The user's implementation specification is the authority for this project. The directory was empty when inspected; no existing GLM or Claude integration exists here. Build directly in this requested directory without modifying the enclosing repository's unrelated projects.

Use TypeScript, the requested official `@modelcontextprotocol/sdk` v1 maintenance package, Zod, and Node's standard library. Expose exactly five stdio tools. The client owns every GLM launch, output consumer, exit code, and cancellation. The monitor never starts an agent.

Each workspace owns one or more dedicated iTerm2 windows. The initial session runs a fixed Node log viewer waiting for its first agent. Additional sessions run that same viewer as their initial command, never a command typed into a shell. Pass arguments to fixed AppleScript files; track returned window/session IDs and a random per-session ownership marker. Verify both containment and ownership before every mutation. Refuse window closure if unregistered sessions have been added. Treat missing sessions as stale without selecting any fallback. Do not adopt sessions after a server restart.

Keep a split tree and select the largest suitable leaf deterministically. Start with a vertical split, then split the left and right columns horizontally to produce the specified 2×2 progression. Enforce a minimum terminal size and a configurable pane limit, spilling into another owned window. Explicit overrides select the requested parent/direction subject to minimum size.

Use private `~/.glm-agent-monitor/{logs,state}` directories; all identifiers are validated and workspace/pane IDs are generated UUIDs. Reject symlinks, hard-linked files, unsafe permissions, and non-regular files. Open files with `O_NOFOLLOW`, create logs exclusively, and check descriptors. Use private control files and a heartbeat lease so viewers stop if the server dies. Viewers poll and read bounded chunks with backpressure, preserve SGR colors and ordinary whitespace, and suppress dangerous terminal control sequences. No content is returned through MCP.

Serialize registry mutations, including conflicting iTerm operations, using one short queue (simpler and stronger than per-workspace queues at the configured small scale). Keep delayed closures outside the queue. Reserve log identities for a workspace's lifetime; duplicate opens fail rather than returning an existing path that a caller might truncate. Close calls are idempotent. Keep active logs protected even after manual pane closure until the orchestrator reports completion. Private active-log leases across server instances prevent retention from deleting another monitor's live logs; stale leases conservatively preserve orphaned logs.

Retention deletes only inactive managed logs older than seven days or oldest inactive logs under disk pressure. Never truncate/delete active logs. Disk limits are admission limits plus periodic inactive cleanup, not a quota on an external writer. Bound all counts, delays, AppleScript output, and timeouts. On shutdown stop admission, drain operations, stop viewers, close only validated owned sessions/windows, and report failures on stderr without leaking script output or client data.

Verify SDK APIs against the official v1 documentation and installed declarations. iTerm2 documentation and the installed `iTerm2.sdef` confirm split horizontal = above/below, split vertical = side by side, custom initial command support, session IDs, and user variables.

Tests use an in-memory iTerm mock, real temporary private files, actual stdio SDK round trips, and subprocess boundary tests. Native tests are separately opt-in, create only UUID test workspaces, and never inspect unrelated terminal contents. Document exactly what ran.
