# Memory for upstream Pi (ocsi-pi)

The Pi adapter for the [opencode-self-improvement](https://github.com/abogartz/opencode-self-improvement)
memory engine: fourteen memory tools, relevant context, automatic turn-end and
compaction capture, `/repo-init`, `/memory-report` and `/memory`, and
combined/per-harness statistics. It uses the same memory engine and store as
OpenCode and the other external adapters.

Extracted from the engine repository on 2026-12-09, where it shipped bundled
as `opencode-self-improvement`'s `./pi` entry point from version 0.40.0. This
package is the maintained Pi adapter from that version onward.

## Install

Pi 1.7.0 (`@earendil-works/pi-coding-agent`) runs on its own Node runtime —
plain `pi`, no Bun required. Pi 1.7.0's floor is Node 22.19.0, which provides
the `node:sqlite` store lock the engine uses. Tested against upstream Pi
1.7.0; the older `@mariozechner/pi-coding-agent` package and earlier are
untested.

```sh
pi install npm:ocsi-pi
```

Restart Pi after installing or updating. The package pins the engine it was
built against (`opencode-self-improvement@0.59.38`) and declares that pin as a
runtime dependency, so installs do not silently pick up an incompatible engine.

## Share and configure

Set `OPENCODE_MEMORY_DIR` to the same absolute directory for Pi, oh-my-pi
([ocsi-oh-my-pi](https://github.com/abogartz/ocsi-oh-my-pi)) and OpenCode.
Launch them in the same project directory to share project memories; explicit
global memories are eligible across projects.

Pi reads `pi.json` in that memory directory (default:
`~/.config/opencode/memory/pi.json`); set `PI_MEMORY_CONFIG` to another path.
Settings are validated at startup and do not affect the other adapters.
Set `captureEveryNTurns` to a positive integer to schedule capture or to
`0` to disable only the turn-count trigger. Numeric strings are accepted.
Invalid values, including booleans and blank strings, prevent the extension
from loading.

**Automatic capture is enabled by default** — an additional model call using
the current model and Pi's configured provider/auth registry, with credentials
best-effort scrubbed and thinking blocks and raw tool results excluded. Normal
provider charges apply. Set `autoCapture` to `false` to disable it. See the
engine's [shared options reference](https://github.com/abogartz/opencode-self-improvement/blob/main/docs/reference/options.md).

## Verify or remove

1. Run `/memory-report`, then `/repo-init` if desired.
2. Have Pi read a project file and explicitly save a verified fact with
   `memory_remember`.
3. Start another session in the same project and recall it with `memory_recall`.
4. Recall it from OpenCode or ocsi-oh-my-pi using the same store.

Run `pi list`, then `pi remove <source>` with the source it shows (for a
registry install, `npm:ocsi-pi`). Removal leaves the store intact. Restart Pi
after registration changes.

## Limits

Pi does not have oh-my-pi's extra-context compaction hook; capture starts only
after successful compaction and mines the original snapshot. Cooperative
shutdown awaits accepted capture passes and their terminal evidence without a
cleanup timer.

## Working on the plugin

```sh
npm ci
npm run typecheck
pi install .
pi list
```

Pi links a local directory, so retain it. The package's `pi.extensions`
manifest selects the adapter entry point. Host SDKs are development
dependencies and peer requirements, not shipped runtime dependencies.

Release and validation records — the semantic-release flow, the npm
trusted-publisher setup, and the load test against the packed package — are in
[DEVELOPMENT.md](DEVELOPMENT.md). The engine-side contract this adapter
implements is documented in the engine repository's
[adapter API guide](https://github.com/abogartz/opencode-self-improvement/blob/main/docs/reference/adapter-api.md).