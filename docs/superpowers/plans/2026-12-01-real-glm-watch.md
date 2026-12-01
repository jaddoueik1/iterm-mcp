# Fix the actual GLM watcher

The user supplied a real log and the `~/.claude/bin/glm-watch` command. Investigation found that this is a separate old Bash/jq viewer, unaffected by the MCP renderer changes. The inspected log contains 3,270 JSONL records: 3,190 thinking-activity pings, 27 tool calls/results, large file-read responses, and seven records beyond the old 16 Ki-character formatter limit. No real log contents, project filenames, session identifiers or credentials will be committed or published.

- [x] Reproduce these shapes with synthetic regression fixtures: heartbeat floods, long Bash commands, large Read results, tool/result correlation and source timestamps.
- [x] Add compact defaults to the shared renderer, retaining an explicit full-detail mode and all raw files. Aggregate activity metadata, summarize tool actions/results, keep errors visible, use producer timestamps, and parse bounded structured records up to 256 Ki characters.
- [x] Provide a read-only local `glm-watch` CLI preserving `-n [logfile]` and follow behavior; reuse the same renderer and terminal filter, without jq/tail or GLM execution. This CLI is not an MCP tool and does not change managed-path restrictions.
- [x] Verify on the actual supplied file locally, build/test/package/review, then back up and replace only the user's old glm-watch launcher with a fixed local entrypoint. Installing outside the workspace required approved filesystem escalation; no agent launcher or GLM skill behavior changes.
- [ ] Publish the corrected package and source using the established GitHub destination, verify the actual installed command and report the concrete output change. The original log and existing GLM stdout consumers must remain untouched.
