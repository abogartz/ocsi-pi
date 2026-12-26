# Native integration checks

Run `npm ci` and `npm run test:native` with Node 24.15.0, Bun 1.4.4 and
registry access. Each scenario gets a fresh project, home and memory store.
The model runs on loopback with scripted replies.

- `install.test.mjs` reads the first shell block in the README. The pinned
  CLI installs the published adapter and a fresh CLI process must offer
  `memory_recall` to the model. This check needs the public registry.
- `node-launcher.test.mjs` packs the checkout, installs the archive in a
  fresh project and registers that copy with Pi. The Node CLI must offer
  all 14 memory tools on the first request, read a file, save a fact from
  it and finish the turn.
  Installing the archive can download dependencies from the registry.
- `shutdown.test.mjs` loads the **checkout** into the pinned SDK under Bun.
  It checks that disposal waits for an answered request to persist and
  that an unanswered request is cancelled with a timeout receipt.
  [The queue runner](./queued-shutdown-runner.ts), adapted from the
  [original queue test](https://github.com/abogartz/opencode-self-improvement/blob/3d48b1dac0cd03d00b1be1b1f02bb34dbe9a49a0/test/host/pi-shutdown.test.ts),
  drives the registered callbacks directly with scripted generation.
  Both the active and queued captures must have saved their facts and
  written completion receipts when shutdown returns.
  To check the store and evidence with the same parser as the engine, the
  test runner reads the pinned engine's internal source files. Recheck
  these test-only paths on engine upgrades.
- `delivery.test.mjs` checks the tool result received by the loopback model
  against the retrieval ledger. Only an intact memory earns credit. A later
  extension can clip the fact while leaving the pull header in place.
  Disabled pulls earn no credit. When only tool arguments are searched,
  a matching filename earns credit. A match in the file body alone does not.
- `usage.test.mjs` counts input, output and reasoning tokens across two
  streamed turns. It cancels a third turn during preparation, then reopens
  the saved session in a fresh process. It checks the report before sending
  another prompt and verifies the new totals and provider call count.
- `gates.test.mjs` runs Pi's Bash and PowerShell tools with scripted process
  exits. A failed check and successful retry must produce one learning record
  linked to both calls. The test does not launch either shell.
- `lifecycle.test.mjs` saves a fact from a file in a persistent Pi session.
  It starts a new session and resumes the original, forks, navigates the
  tree or reloads the extension. After each transition, an unsupported
  write must be blocked. The original fact must reach the model in the
  system context before recall and again in the recall result.
  Run `node --test native/lifecycle.test.mjs` for the four scenarios.
- `compaction.test.mjs` checks project and global anchors, an empty store,
  override and cancellation, capture policy, repeated summaries, retries
  and custom stream routing across ten isolated sessions.
- `provider.test.mjs` checks eight registered-provider scenarios. They cover
  success, sanitized errors and throws, continuation, cancellation, two
  turns and long sessions with and without delta capture.
- `child.test.mjs` tests the watchdog independently. Each child reports
  the phase, elapsed time and exit status. A timeout also names the limit
  and includes the child's output, even if it already printed PASS.
  After exit, inherited pipes have a separate five-second drain limit.

To run without registry downloads after setup, use
`node --test --test-concurrency=1 native/child.test.mjs native/compaction.test.mjs native/provider.test.mjs native/shutdown.test.mjs native/delivery.test.mjs native/usage.test.mjs native/gates.test.mjs native/lifecycle.test.mjs`.

## Two-way sharing

Run `npm run test:exchange` with a sibling [ocsi-oh-my-pi](https://github.com/abogartz/ocsi-oh-my-pi)
checkout, or set `OCSI_OMP_DIR` to its directory. Use the revision in
[ci.yml](../.github/workflows/ci.yml) to reproduce CI. Run `npm ci` in
both checkouts first. The SDK runners use Bun with
`--no-install` so missing dependencies fail the test instead of being
downloaded on demand.

The [original exchange](https://github.com/abogartz/opencode-self-improvement/blob/3d48b1dac0cd03d00b1be1b1f02bb34dbe9a49a0/integration/pi/shared-store.test.ts#L458-L525)
now checks both scopes in both directions. A fresh home and process are
used for each turn. The writer reads a file and remembers two facts.
After the file is removed, the other host must see both facts in the
initial context and recall result for the same project. A different
project must see only the global fact. Automatic capture is off so only
explicit writes can supply the answers.

The [original Pi scenarios](https://github.com/abogartz/opencode-self-improvement/tree/3d48b1dac0cd03d00b1be1b1f02bb34dbe9a49a0/integration/pi)
and session setup were adapted from the engine
under the [MIT license](LICENSE).
