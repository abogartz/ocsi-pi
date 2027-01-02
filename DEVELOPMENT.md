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

## Pins

Engine: `opencode-self-improvement@0.59.38` (exact pin). Adapter API version
`0.1.0`, asserted at load via `assertAdapterApiVersion`. Pi peer:
`@earendil-works/pi-coding-agent@1.7.0`. Node floor 22.19.0 (the
`node:sqlite` store lock); CI and the release workflow run Node 24.15.0.

## Print mode and automatic capture

A script can receive the answer from `pi -p` before Pi exits. If the session
qualifies for automatic capture, the adapter waits for the capture pass at
shutdown. Allow for an extra model request when setting a process timeout.
To skip automatic capture, set `"autoCapture": false` in the memory directory's
`pi.json`. For a script that should leave interactive settings alone, point
`PI_MEMORY_CONFIG` at a separate JSON file for that invocation.

### What the print-mode check measured

On Windows x64 with Node 24.15.0, Pi 1.7.0, adapter 0.0.88 and engine 0.56.26,
a scripted local provider handled six pairs of runs per scenario. Each run
used a fresh profile and store. The order alternated within pairs. The last
column is the median difference from the printed answer to process exit,
subtracting the capture-off time from the capture-on time in each pair.

| Task | Requests with capture off | Requests with capture on | Median difference |
| --- | ---: | ---: | ---: |
| Read a file and verify an archive policy | 2 | 3 | +119 ms |
| Same task with a 3.4 s delay in the capture reply | 2 | 3 | +3.52 s |
| Reply OK | 1 | 1 | −12 ms |

All 12 capture-enabled file reads saved the expected fact, verified by
reopening each store after exit. The short prompt skipped capture because
the transcript was too thin. Its small timing difference varied in sign.
Other tests were running on the machine. These timings illustrate the wait
in this fixture and do not predict provider latency or billing.

See [the original paired experiment](https://github.com/abogartz/opencode-self-improvement/issues/571#issuecomment-8038412360)
for the earlier versions and procedure.
