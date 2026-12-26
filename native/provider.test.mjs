import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { run } from "./child.mjs";
import { guest } from "./guest.mjs";
import { provider } from "./provider.mjs";

for (const scenario of [
  "success", "error", "throw", "continuation", "aborted", "two-turns",
  "long-session", "long-session-delta",
]) {
  test("host-registered capture provider: " + scenario, async t => {
    const home = guest(t);
    home.env.PI_MEMORY_CONFIG = join(home.agent, "memory-options.json");
    const turns = [
      { tool_calls: [{ index: 0, id: "read", type: "function",
        function: { name: "read", arguments: JSON.stringify({ path: join(home.cwd, "archive.txt") }) } }] },
      { content: "The archive policy has been verified and the importer respects the staging limit." },
      { content: scenario === "continuation"
        ? "FINAL-PHASE: archive verification and the continuation are complete."
        : "The batch retry limit has been verified and the implementation is complete." },
    ];
    // Only ordinary agent turns use the loopback provider. The SDK routes
    // extraction through the registered provider in the child.
    const url = await provider(t, request => request.tools?.length
      ? turns.shift() ?? { content: "Done." }
      : { content: "Archive verification complete." });
    const { stdout, stderr } = await run("SDK provider " + scenario, [
      "bun", "--no-install", join(import.meta.dirname, "provider-runner.ts"),
      home.cwd, home.agent, url, join(import.meta.dirname, "../src/extension.ts"), scenario,
    ], home, 90_000);
    assert.ok(stdout.includes("PROVIDER-PASS " + scenario), stdout + stderr);
    assert.doesNotMatch(stderr, /extension runtime error/i);
    if (scenario === "error" || scenario === "throw") {
      const dir = join(home.memory, "evidence");
      const evidence = readdirSync(dir).map(file => readFileSync(join(dir, file), "utf8")).join("\n");
      for (const output of [stderr, evidence]) {
        const reason = "provider_error";
        assert.ok(output.includes(`Capture completion failed (${reason})`), output);
      }
      for (const output of [stdout, stderr, evidence]) {
        assert.doesNotMatch(output, /opaqueFixtureCredential7f35a19cd2b64801|Capture provider rejected|Provider transport rejected/);
      }
    } else assert.doesNotMatch(stderr, /hook failed/i);
  });
}
