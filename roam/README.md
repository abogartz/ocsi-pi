# OCSI Memory for Pi Roam

This folder is the Pi Roam worker-facet port of the upstream `ocsi-pi` adapter. It uses the shared `opencode-self-improvement/host` engine and Pi Roam's Durable generation, tool, and compaction hooks; the upstream `src/extension.ts` entry point remains available for the standalone Pi CLI.

The adapter registers the memory tools in each session worker, injects relevant memory into model requests, records tool activity and usage, and captures completed runs. Native compaction summaries are preserved: capture starts before compaction, and memory bookkeeping completes only after a successful terminal compaction task. Pi Roam's compaction hook has no system-message sink, so memory anchors are injected into ordinary generation requests rather than replacing the native summarizer.

## Install

Pi Roam 1.12.0 requires Node 26.15.1 or newer. Install the repository's dependencies before installing a folder source; Pi Roam does not run npm in that folder. npm and git sources install their declared dependencies during installation. The `chord.external` entry keeps `opencode-self-improvement` as a Node external because its host entry uses `import.meta.url`, which Pi Roam does not allow inside a bundled plugin script.

```sh
npm install --ignore-scripts
pi-roam plugin install /path/to/ocsi-pi --yes
```

The plugin is named `abogartz.ocsi`. Its worker facet requires `pi.harness` and is loaded into each session worker.

## Configuration and capture

Configuration uses the existing `OPENCODE_MEMORY_DIR` and `PI_MEMORY_CONFIG` settings, so the memory store can be shared with the other OCSI adapters. `PI_MEMORY_CONFIG` names a JSON options file; without it, the adapter reads `pi.json` beneath the memory directory. For a first installation, disable automatic capture until you have validated the adapter and explicitly want it:

```json
{
	"autoCapture": false
}
```

Set `autoCapture` to `true` to enable capture. `captureOnCompact` controls capture during compaction independently. Manual memory tools and relevant-context injection remain available with automatic capture disabled.

## Validation

```sh
npm run typecheck
npm run typecheck:roam
npm test
npm run test:roam
pi-roam plugin check
```

The adapter tests use isolated temporary memory stores and controlled lifecycle handlers; they do not enable capture in a live Pi session.
