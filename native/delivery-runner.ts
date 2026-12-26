import assert from "node:assert/strict";
import { join } from "node:path";
import type { ExtensionFactory } from "@earendil-works/pi-coding-agent";
import { createPiMemory } from "../src/extension.ts";
import { parseLine } from "../node_modules/opencode-self-improvement/src/core/logfmt/format.ts";
import { captureLagLines } from "../node_modules/opencode-self-improvement/src/status/metrics.ts";
import { resolveRepo } from "../node_modules/opencode-self-improvement/src/identity/repokey.ts";
import { PULL_HEADER } from "../node_modules/opencode-self-improvement/src/inject/pull.ts";
import { appendMemory } from "../node_modules/opencode-self-improvement/src/store/files/append.ts";
import { readRides } from "../node_modules/opencode-self-improvement/src/telemetry/ledger.ts";
import { openSession } from "./session.ts";

const [agentDir, baseUrl, scenario, file] = process.argv.slice(2);
const cwd = process.cwd();
const fact =
  "When azurite deployment reports a stale manifest: rebuild the project manifest using the cobalt queue before retrying the release.";
const prefix = fact.slice(0, 54);
const matchingArgs = scenario === "matching-arguments";
const observation = matchingArgs
  ? "The checklist is ready."
  : "azurite deployment stale manifest cobalt queue";
await Bun.write(join(cwd, file), observation);
const id = await appendMemory({
  type: "learning",
  scope: "azurite",
  content: fact,
  repo: resolveRepo(cwd).key,
});

let placed: boolean | undefined;
const formatter: ExtensionFactory = (pi) => {
  pi.on("tool_result", async (event) => {
    if (event.toolName !== "read") return;
    placed = JSON.stringify(event.content).includes(fact);
    if (scenario !== "clipped") return;
    return {
      content: event.content.map((part) =>
        part.type === "text"
          ? { ...part, text: part.text.replace(fact, prefix) }
          : part,
      ),
    };
  });
};
const memory = createPiMemory({
  options: {
    autoCapture: false,
    ...(scenario === "disabled" && { pullTools: [] }),
    ...((scenario === "arguments-only" || matchingArgs) && { pullOutputChars: 0 }),
  },
});
const { session, runtime } = await openSession(cwd, agentDir, baseUrl, {
  extensions: [memory, formatter],
});
try {
  await session.prompt("DELIVERY::turn inspect the requested file");
  assert.ok(JSON.stringify(session.messages.at(-1)).includes("DELIVERY-DONE"));
  const results = await Bun.file(join(agentDir, "delivery.json")).json();
  assert.equal(results.length, 1);
  const delivered = JSON.stringify(results[0].content);
  const kept = scenario === "kept" || matchingArgs;
  assert.ok(delivered.includes(observation), delivered);
  assert.equal(placed, kept || scenario === "clipped", "Placement before formatting");
  assert.equal(delivered.includes(PULL_HEADER), kept || scenario === "clipped", delivered);
  assert.equal(delivered.includes(fact), kept, delivered);
  if (scenario === "clipped") {
    assert.ok(delivered.includes(prefix), delivered);
    const dropped = (await captureLagLines()).map(parseLine)
      .filter(row => row?.ev === "pull_undelivered");
    assert.deepEqual(dropped.map(row => [row?.tool, row?.stage, Number(row?.rows)]),
      [["read", "request", 1]]);
  }
  const credits = (await readRides()).filter((row) => row.src === "pull");
  assert.deepEqual(credits.map((row) => row.mems), kept ? [[id]] : []);
  console.log(`DELIVERY-PASS ${scenario}`);
} finally {
  await runtime.dispose();
}
