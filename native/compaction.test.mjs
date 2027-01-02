import assert from "node:assert/strict";
import { join } from "node:path";
import test from "node:test";
import { run } from "./child.mjs";
import { guest } from "./guest.mjs";

for (const scenario of [
  "anchors", "empty", "override", "cancel", "capture", "capture-disabled",
  "capture-cancelled", "repeated", "retry", "routing",
]) {
  test("Pi compaction: " + scenario, async t => {
    const home = guest(t);
    const { stdout, stderr } = await run("SDK compaction " + scenario, [
      "bun", "--no-install", join(import.meta.dirname, "compaction-runner.ts"),
      home.cwd, home.agent, scenario,
    ], home, 90_000);
    assert.ok(stdout.includes("COMPACTION-PASS " + scenario), stdout + stderr);
    assert.doesNotMatch(stderr, /extension runtime error|hook failed/i);
  });
}
