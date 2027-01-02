import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { initNotice } from "../src/runtime.ts";

test("only print mode reports repo-init counts and repeat runs on stderr", (t) => {
  const root = mkdtempSync(join(tmpdir(), "pi-print-init-"));
  t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 5 }));
  const cwd = join(root, "project");
  mkdirSync(cwd);
  writeFileSync(
    join(cwd, "package.json"),
    JSON.stringify({ name: "example", scripts: { test: "echo test" } }),
  );
  // Run in a child so the engine's cached SQLite handles close before cleanup.
  const fixture = fileURLToPath(
    new URL("./print-init.fixture.ts", import.meta.url),
  );
  const result = spawnSync(process.execPath, ["--import", "tsx", fixture, root], {
    encoding: "utf8",
    timeout: 30000,
    env: {
      PATH: process.env.PATH,
      SystemRoot: process.env.SystemRoot,
      HOME: root,
      USERPROFILE: root,
      OPENCODE_MEMORY_DIR: join(root, "memory"),
      NODE_NO_WARNINGS: "1",
    },
  });
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, "");
  assert.deepEqual(result.stderr.trim().split(/\r?\n/), [
    "/repo-init: written=1, collapsed=0, blocked=0.",
    "/repo-init: already initialized, no changes.",
  ]);
});

test("only the final repair line supplies repair counts", () => {
  const report =
    "Initialized project (root PRIVATE, head -).\nScripts: none detected\n" +
    "Memories: written=1, collapsed=0, blocked=0; stamp NOT recorded (" +
    "PRIVATE/repo, 9 retired by GATE-2 while re-tagging) — init will run again";
  assert.doesNotMatch(initNotice(report), /GATE-2|PRIVATE/);
  const notice = initNotice(
    report + "\nInjection screen: re-tagged=1, blocked=0, partial=1, " +
      "1 without an audit line, 3 left (run init again), 2 retired by GATE-2 while re-tagging",
  );
  assert.match(notice, /stamp write failed/);
  assert.match(notice, /re-tagged=1, blocked=0, partial=1/);
  assert.match(notice, /audit records missing/);
  assert.match(notice, /rows remain to be checked/);
  assert.match(notice, /additional memories retired by GATE-2: 2/);
  assert.doesNotMatch(notice, /PRIVATE|GATE-2: 9/);
});

test("print summaries omit scripts and never turn warnings into success", () => {
  const counts = "Memories: written=1, collapsed=2, blocked=3";
  const report = `Initialized project (root PRIVATE, head -).\nScripts (1):\n- PRIVATE\n${counts}`;
  assert.equal(
    initNotice(`${report}; stamp=2026-12-24T12:00:00.000Z`),
    "/repo-init: written=1, collapsed=2, blocked=3.",
  );
  assert.equal(
    initNotice("Write refused: session PRIVATE has no resolvable repository, so nothing was stored."),
    "/repo-init: write refused. No memories were stored.",
  );
  const repeat =
    "Already initialized for PRIVATE at head - (stamp -). Nothing to do.";
  for (const [result, expected] of [
    ["Unexpected PRIVATE error", "unrecognized result"],
    [`${report}; stamp NOT recorded (PRIVATE)`, "stamp write failed"],
    [`${report}, 1 without an audit line; stamp=-`, "audit records missing"],
    [`${report}; stamp=-\nInjection screen: PRIVATE`, "injection screen"],
    [
      `${repeat}\nInjection screen: re-tagged=2, blocked=1, partial=3`,
      "re-tagged=2, blocked=1, partial=3",
    ],
    [
      `${repeat}\nInjection screen: re-tagged=1, blocked=0, partial=0, 2 retired by GATE-2 while re-tagging`,
      "additional memories retired by GATE-2: 2",
    ],
    [`${repeat} (stamp migrated from a store row)`, "legacy stamp migrated"],
    [
      `${repeat}\nLegacy stamp row NOT retired (PRIVATE)`,
      "legacy stamp row still present",
    ],
    [
      `${repeat}\nInjection screen: re-tagged=1, blocked=0, partial=0, 2 left (run init again)`,
      "rows remain to be checked",
    ],
  ]) {
    const notice = initNotice(result);
    assert.ok(notice.includes(expected), notice);
    assert.match(notice, /future runs use --mode json/);
    assert.doesNotMatch(notice, /PRIVATE|written=|no changes/);
  }
});
