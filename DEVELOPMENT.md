# Development notes

Notes for anyone working on this adapter: what was verified, when, and which
pins the code depends on.

## Working on the plugin

```sh
npm ci
npm run typecheck
npm test
pi install .
pi list
```

Pi links a local directory, so retain it. The package's `pi.extensions`
manifest selects the adapter entry point. Host SDKs are development
dependencies and peer requirements, not shipped runtime dependencies.

The engine documents the adapter contract in its
[adapter API guide](https://github.com/abogartz/opencode-self-improvement/blob/main/docs/reference/adapter-api.md).

### Capture timing

Pi lacks oh-my-pi's extra-context compaction hook. Compaction capture starts
only after successful compaction and uses the original snapshot. During
cooperative shutdown, Pi waits for accepted capture passes to finish and
record their outcomes. There is no separate cleanup timer.

## Adapter history

Extracted from the engine repository on 2026-12-09, where it shipped bundled
as `opencode-self-improvement`'s `./pi` entry point from version 0.40.0. This
package is the maintained Pi adapter from that version onward.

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

`npm view ocsi-pi version` reported 0.0.2 on December 9.

## Package load verification: 2026-12-09

The scratch project used `npm install ocsi-pi@0.0.2` from the npm registry.
That release pinned engine 0.49.2. The package loaded through a minimal Pi
API stub with a hermetic store (`OPENCODE_MEMORY_DIR`). All 14 memory tools and 3
commands registered; one `memory_remember` write passed the 4-gate write
pipeline and persisted; one `memory_recall` returned the row.

## Registry install verification on 2026-12-24

On Windows, the README command installed adapter 0.0.30 with engine 0.55.1
in a fresh home. After restart, Pi offered all 14 memory tools, including
`memory_recall`, to a scripted provider. See the
[verification in core PR #820](https://github.com/abogartz/opencode-self-improvement/pull/820).

## Pins

Engine: `opencode-self-improvement@0.59.37` (exact pin). Adapter API version
`0.1.0`, asserted at load via `assertAdapterApiVersion`. Pi peer:
`@earendil-works/pi-coding-agent@1.7.0`. Node floor 22.19.0 (the
`node:sqlite` store lock); CI and the release workflow run Node 24.15.0.
