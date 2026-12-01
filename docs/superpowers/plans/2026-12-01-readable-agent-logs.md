# Readable GLM agent logs

The user requested clearer, prettier logs for both plain text and JSON/JSONL. Format the viewer, preserving original log bytes and the orchestrator's existing consumers and process lifecycle.

Use an append-only terminal presentation: a colored agent/task header, timestamped records, readable severity and role labels, decoded text/thinking/tool/result events, coalesced streaming deltas, indented JSON details, and a final status/elapsed/byte-count summary. Preserve ordinary text, ANSI colors, Unicode, carriage returns and prompt output without a newline. Apply the terminal-control filter after JSON decoding. Bound pending records and JSON detail depth; stream oversized records verbatim rather than buffering indefinitely. No dependencies, network calls, agent launch logic, or new MCP execution capabilities.

- [x] Write failing viewer integration tests for plain text, structured events, streaming deltas, decoded terminal escapes and preserved source files.
- [x] Implement the bounded formatter and integrate it into the fixed viewer, with pure formatting tests for edge cases and chunk boundaries.
- [x] Update documentation and version metadata for the improved package. Verify ordinary, package and native suites and perform a focused independent review.
- [x] Push the verified enhancement and create a new immutable release tarball, retaining the existing v1.0.0 release. Verify its npx installation and provide the upgrade command. Use the previously authorized GitHub publishing destination; hosted Actions/npmjs authorization constraints remain as previously established.

Review: reproduced and corrected JSON-looking prompt stalls, missing usage/legacy function-call records, mixing independent completion choices, top-level error-stack omission, plain DONE-marker omission, and a split-SGR preservation error. All six regression tests failed before their fixes and pass with the full 61-test suite. Multiple choices use the generic indexed JSON representation; they are not reordered or concatenated. No dependency or subprocess/network path was added.

Native evidence: the final suite passed with live plain text and JSON in four dedicated test panes, spillover, explicit splits and exact cleanup. One earlier attempt failed its four-second explicit-window-close assertion; the test session was gone when inspected afterward, and the final rerun passed without changing closure code or iTerm2 preferences. Record this timing variability rather than claiming that every attempted native run passed.

Delivery: commit c11ca66 and annotated tag v1.1.0 were pushed. The hosted release job did not start; the tested local tarball was attached directly to the public v1.1.0 GitHub Release. Its recorded SHA-256 matches the local artifact. The actual published URL was exercised through npx; MCP version 1.1.0, all five tools and empty-workspace metadata were verified. The existing v1.0.0 tag/asset remains unchanged.
