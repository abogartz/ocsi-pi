# Development notes

Notes for anyone working on this adapter: what was verified, when, and which
pins the code depends on.

## Release flow verification: 2026-12-09

The first fully automated release ran end to end on this date, proving the
release flow before this adapter's extraction from
`opencode-self-improvement` cuts over. What was verified, in order:

1. A `fix:` commit (`d968450`, normalizing the `repository` field to the spec
   object form) was pushed to `main`.
2. semantic-release computed the bump: next version 0.0.2 (release run
   48355710452).
3. The version-bump commit and the `v0.0.2` tag were pushed to `main` with a
   short-lived ocsi-triager App installation token: the `Main` ruleset
   requires PRs and lists the triager App as a bypass actor, so the default
   token would be refused.
4. npm accepted the publish through OIDC trusted publishing — no NPM_TOKEN
   anywhere — and signed a provenance statement (sigstore transparency log
   index 4312694277).
5. GitHub Release `v0.0.2` was created with generated notes.

`npm view ocsi-pi version` reports 0.0.2.

## Package load verification: 2026-12-09

The published package was installed from the npm registry into a scratch
project (`npm install ocsi-pi@0.0.2`, which resolves the pinned engine
`opencode-self-improvement@0.59.38`) and loaded through a minimal Pi API stub
with a hermetic store (`OPENCODE_MEMORY_DIR`). All 14 memory tools and 3
commands registered; one `memory_remember` write passed the 4-gate write
pipeline and persisted; one `memory_recall` returned the row.

The real-harness install (`pi install npm:ocsi-pi`) is deferred to cutover:
the working machine's Pi currently loads the pre-extraction extension
(`npm:opencode-self-improvement`), and installing both at once would
double-register the memory tools. The swap happens when the core removal PR
lands.

## Packed adapter verification on 2026-12-30

Loaded the npm tarball's extension with `-e` in isolated Pi RPC sessions
on 1.7.0, 1.8.0, 1.9.1, 1.10.0, 1.11.0 and 1.12.0. The runs used Node 24.24.0.
Pi 1.7.0 and 1.12.0 also passed on Node 22.19.0.

On Pi 1.7.0 and 1.12.0, we also ran `pi install` with the
local package directory and repeated the checks without `-e`. The hosts
loaded the adapter from their isolated profiles on restart.

With a scripted local provider, all 14 tools registered, later sessions
recalled explicit saves, and automatic capture worked both during a
session and at compaction.

## Pins

Engine: `opencode-self-improvement@0.59.38` (exact pin). Adapter API version
`0.1.0`, asserted at load via `assertAdapterApiVersion`. Pi peer:
`@earendil-works/pi-coding-agent@^1.7.0`. Development and CI use Pi 1.12.0.
The engine's `node:sqlite` store lock requires Node 22.19.0 or later.
CI and the release workflow run Node 24.15.0.
