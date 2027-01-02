import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { run } from "./child.mjs";
import { guest } from "./guest.mjs";
import { provider } from "./provider.mjs";

for (const scenario of ["kept", "clipped", "disabled", "arguments-only", "matching-arguments"]) {
  test("Pi contextual delivery and pull credit: " + scenario, async t => {
    const home = guest(t);
    const path = scenario === "matching-arguments"
      ? "azurite-deployment-stale-manifest-cobalt-queue.txt" : "observations.txt";
    const calls = [];
    const url = await provider(t, request => {
      calls.push(request);
      if (calls.length === 1) {
        return { tool_calls: [{ index: 0, id: "read-delivery", type: "function",
          function: { name: "read", arguments: JSON.stringify({ path }) } }] };
      }
      // Inspect the tool result as serialized for the model, after all extensions.
      const results = request.messages.filter(m => m.role === "tool");
      writeFileSync(join(home.agent, "delivery.json"), JSON.stringify(results));
      return { content: "DELIVERY-DONE" };
    });
    const { stdout, stderr } = await run("Pi delivery " + scenario, [
      "bun", "--no-install", join(import.meta.dirname, "delivery-runner.ts"),
      home.agent, url, scenario, path,
    ], home, 30_000);
    assert.equal(calls.length, 2);
    assert.ok(calls[0].tools.some(tool => tool.function.name === "memory_recall"), "Adapter missing");
    assert.ok(stdout.includes("DELIVERY-PASS " + scenario), stdout + stderr);
    assert.doesNotMatch(stderr, /extension runtime error|hook failed/i);
  });
}
