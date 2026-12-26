import assert from "node:assert/strict";
import { join } from "node:path";
import test from "node:test";
import { run } from "./child.mjs";
import { guest } from "./guest.mjs";
import { provider } from "./provider.mjs";

for (const shell of ["bash", "powershell"]) {
  test("Pi preserves gate evidence when " + shell + " fails then passes", async t => {
    const home = guest(t);
    const calls = ["gate-fail", "gate-retry"].map(id => ({
      tool_calls: [{ index: 0, id, type: "function",
        function: { name: shell, arguments: JSON.stringify({ command: "bun test" }) } }],
    }));
    const url = await provider(t, () => calls.shift() ?? { content: "Recovered." });
    const { stdout, stderr } = await run("Pi gate recovery " + shell, [
      "bun", "--no-install", join(import.meta.dirname, "gates-runner.ts"),
      home.cwd, home.agent, url, shell,
    ], home, 30_000);
    assert.ok(stdout.includes("GATES-PASS " + shell), stdout + stderr);
    assert.doesNotMatch(stderr, /extension runtime error|hook failed/i);
  });
}
