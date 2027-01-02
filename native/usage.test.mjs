import assert from "node:assert/strict";
import { join } from "node:path";
import test from "node:test";
import { run } from "./child.mjs";
import { guest } from "./guest.mjs";
import { provider } from "./provider.mjs";

test("Pi counts streamed turns once across cancelled preparation and restart", async t => {
  const home = guest(t);
  const streams = [];
  const url = await provider(t, request => {
    const [input, output, reasoning] = [
      [100, 20, 4], [122, 24, 2], [78, 16, 1],
    ][streams.length] ?? [0, 0, 0];
    streams.push(request.stream);
    return {
      content: "USAGE-DONE",
      usage: {
        prompt_tokens: input, completion_tokens: output + reasoning,
        total_tokens: input + output + reasoning,
        completion_tokens_details: { reasoning_tokens: reasoning },
      },
    };
  });
  for (const phase of ["write", "resume"]) {
    const { stdout, stderr } = await run("Pi usage " + phase, [
      "bun", "--no-install", join(import.meta.dirname, "usage-runner.ts"),
      home.agent, url, phase,
    ], home, 30_000);
    assert.ok(stdout.includes("USAGE-PASS " + phase), stdout + stderr);
    assert.doesNotMatch(stderr, /extension runtime error|hook failed/i);
    assert.deepEqual(streams, phase === "write" ? [true, true] : [true, true, true]);
  }
});
