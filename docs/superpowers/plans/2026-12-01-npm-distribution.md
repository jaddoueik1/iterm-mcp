# npm distribution and GitHub delivery

The user authorized pushing this project to `git@github.com:jaddoueik1/iterm-mcp.git` and creating an npm package usable directly from MCP configuration. The GitHub repository is public and empty. GitHub authentication works; this machine has no npm login. Preserve all runtime security boundaries and keep the built output locally.

- [x] Make the current `glm-agent-monitor-mcp` package publishable with explicit packaged files, license, repository metadata, executable permissions and a build-before-pack hook. No additional runtime dependencies.
- [x] Build an actual tarball; install it in a clean temporary prefix and verify its executable, all five MCP tools, packaged AppleScript/viewer/skill, and operation without a source checkout.
- [x] Add CI and tagged GitHub Releases containing the prebuilt npm tarball. Add separate npm publishing automation supporting OIDC or a repository NPM_TOKEN, with exact tag/version checks and no install hooks.
- [x] Document version-pinned npx MCP configuration for GitHub release tarballs and npmjs, including the one-time npm authentication/trusted publisher setup.
- [x] Run tests, package smoke test, audits and final distribution review. Initialize only this folder as its own repository, commit the complete project and push main without modifying the enclosing repository.
- [ ] Tag/release v1.0.0, check Actions results and verify that its downloadable tarball can be used by npx. Publish to npmjs if authorized authentication is available; otherwise leave a concrete usable GitHub package and report the exact remaining npm setup.

Review focus: package excludes logs/state/tokens/source-only build dependencies; no install-time code or runtime network added; precompiled AppleScript and viewer paths still resolve from npm installation; executable mode survives npm pack; release tag exactly matches package version; publishing is restricted to the repository's main lineage, with no pull-request access to publishing credentials.
