import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { run } from "./child.mjs";
import { guest } from "./guest.mjs";
import { provider } from "./provider.mjs";

const fact =
  "When azurite deployment reports a stale manifest: rebuild using the cobalt queue before retrying.";
const other =
  "When vermilion deploy fails to authenticate: refresh the saffron token before restarting the release.";
const remember = content => ["memory_remember", {
  type: "learning", scope: "azurite", content, status: "settled",
}];

for (const scenario of ["new-resume", "fork", "tree", "reload"]) {
  test("Pi lifecycle: " + scenario, async t => {
    const home = guest(t);
    const path = join(home.cwd, "observations.txt");
    writeFileSync(path, fact);
    // Each null finishes one prompt. New/resume also probes the empty session.
    const steps = [
      ["read", { path }], remember(fact), null,
      ...(scenario === "new-resume" ? [remember(other), null] : []),
      remember(other), null,
      ["memory_recall", { query: "azurite deployment cobalt queue" }], null,
    ];
    const requests = [];
    const url = await provider(t, request => {
      const step = steps[requests.length];
      requests.push(request);
      if (!step) return { content: "LIFE-DONE" };
      const [name, args] = step;
      return { tool_calls: [{ index: 0, id: "life-" + requests.length, type: "function",
        function: { name, arguments: JSON.stringify(args) } }] };
    });
    // Local peaks in ms for new-resume, fork, tree and reload respectively:
    // Windows 8377/1405/1298/1252, Arch Linux (WSL) 857/494/420/411.
    // Keep the original 90s per scenario (>10x the peak) for slow CI runners.
    const { stdout, stderr } = await run("Pi lifecycle " + scenario, [
      "bun", "--no-install", join(import.meta.dirname, "lifecycle-runner.ts"),
      home.agent, url, scenario,
    ], home, 90_000);
    assert.ok(stdout.includes("LIFECYCLE-PASS " + scenario), stdout + stderr);
    assert.doesNotMatch(stderr, /extension runtime error|hook failed/i);
    assert.equal(requests.length, steps.length);
    // The original read may still be in the transcript. Check only the system
    // context sent before recall, then the tool's own answer on the next request.
    const system = requests.at(-2).messages.filter(m => ["system", "developer"].includes(m.role));
    assert.ok(JSON.stringify(system).includes(fact), "Missing fact in context before recall");
    const recalled = requests.at(-1).messages.at(-1);
    assert.equal(recalled.role, "tool");
    assert.ok(JSON.stringify(recalled.content).includes(fact), "Missing fact in recall result");
  });
}
