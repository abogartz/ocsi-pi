# Memory for upstream Pi (ocsi-pi)

Adds 14 memory tools, relevant context and automatic capture to Pi.

## Install

Use Pi 1.7.0 (`@earendil-works/pi-coding-agent`) on Node.js 22.19.0 or later.

```sh
pi install npm:ocsi-pi
```

If Pi still loads the bundled `opencode-self-improvement` extension,
use [`pi list` and `pi remove`](#verify-or-remove) on the old source to avoid duplicate tools.
Restart Pi after installation or updates. Pi uses `node:sqlite` without Bun.
The older `@mariozechner/pi-coding-agent` is untested.

The adapter pins [the memory engine](https://github.com/abogartz/opencode-self-improvement)
to an exact version in [package.json](https://github.com/abogartz/ocsi-pi/blob/main/package.json). It captures at turn end and after
compaction. Use `/memory` or `/memory-report` for combined and per-host statistics.

## Share and configure

Set `OPENCODE_MEMORY_DIR` to the same absolute directory for Pi, oh-my-pi
([ocsi-oh-my-pi](https://github.com/abogartz/ocsi-oh-my-pi)) and OpenCode.
Launch them in the same project directory to share project memories; explicit
global memories are eligible across projects.

Pi reads `pi.json` in that memory directory (default:
`~/.config/opencode/memory/pi.json`); set `PI_MEMORY_CONFIG` to another path.
Settings are validated at startup and do not affect the other adapters.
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

See [development notes](https://github.com/abogartz/ocsi-pi/blob/main/DEVELOPMENT.md#working-on-the-plugin) for setup, tests and releases.
