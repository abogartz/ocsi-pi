import assert from "node:assert/strict";
import { join } from "node:path";
import test from "node:test";
import { guest } from "./guest.mjs";
import { run } from "./child.mjs";
import { provider } from "./provider.mjs";

// Historical CI (#39) peaked at 4.17s on Ubuntu and 6.47s on Windows.
// This port took 10s on Windows. Keep the original 30s bound (3x).
const allowance = 30_000;
for (const scenario of ["answered", "unanswered"]) {
  test("default capture respects real SDK shutdown: " + scenario, async t => {
    const home = guest(t);
    const agentReplies = [
      { tool_calls: [{ index: 0, id: "read-archive", type: "function",
        function: { name: "read", arguments: JSON.stringify({
          path: join(home.cwd, "archive.txt"),
        }) } }] },
      { content: "Verified the archive policy." },
    ];
    const capture = { content: JSON.stringify([{
      type: "context", scope: "batch", status: "settled",
      content: "The nightly archive job keeps fourteen days of tarballs.",
    }]) };
    const url = await provider(t, request => {
      if (request.tools?.length) return agentReplies.shift() ?? { content: "Done." };
      return JSON.stringify(request.messages).includes("You mine one coding-agent session transcript")
        ? capture : { content: "[]" };
    });
    const { stdout, stderr } = await run("SDK shutdown " + scenario, [
      "bun", "--no-install", join(import.meta.dirname, "shutdown-runner.ts"),
      home.cwd, home.agent, url, join(import.meta.dirname, "../src/extension.ts"), scenario,
    ], home, allowance);
    assert.ok(stdout.includes("CAPTURE-SHUTDOWN-PASS " + scenario), stdout + stderr);
    assert.ok(!stderr.includes("timed out"), stderr);
  });
}

test("Pi shutdown saves active and queued captures before returning", async t => {
  const { stdout, stderr } = await run("Pi shutdown active and queued", [
    "bun", "--no-install", join(import.meta.dirname, "queued-shutdown-runner.ts"),
  ], guest(t), allowance);
  assert.ok(stdout.includes("CAPTURE-SHUTDOWN-PASS queued"), stdout + stderr);
});
