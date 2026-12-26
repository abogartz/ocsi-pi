import assert from "node:assert/strict";
import { existsSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import test from "node:test";
import { run } from "./child.mjs";
import { guest } from "./guest.mjs";
import { memoryTools, provider } from "./provider.mjs";

const roots = {
  pi: resolve(import.meta.dirname, ".."),
  "oh-my-pi": resolve(process.env.OCSI_OMP_DIR ?? join(import.meta.dirname, "../../ocsi-oh-my-pi")),
};

async function turn(t, adapter, phase, home, store, query, steps) {
  home.env.OPENCODE_MEMORY_DIR = store;
  if (adapter === "oh-my-pi") home.env.PI_CONFIG_DIR = ".omp";
  let first;
  let index = 0;
  const url = await provider(t, request => {
    if (!request.tools?.length) return { content: "[]" };
    first ??= request;
    const step = steps[index++];
    if (!step) return { content: "SHARE-DONE" };
    const [name, args] = step;
    return { tool_calls: [{ index: 0, id: "share-" + index, type: "function",
      function: { name, arguments: JSON.stringify(args) } }] };
  });

  // The multi-child cases in #39 took up to 33s in CI. The slowest local
  // phase took 25.4s on Windows and 9.9s on Linux under concurrent load.
  // Keep the original 90s per child for more than 3x the local peak.
  const { stderr } = await run("shared store " + adapter + " " + phase, [
    "bun", "--no-install", join(import.meta.dirname, "exchange-runner.ts"),
    adapter, roots[adapter], home.agent, url, query,
  ], home, 90_000);
  assert.doesNotMatch(stderr, /extension runtime error/);
  assert.ok(first, "Missing agent request: " + stderr);
  const names = first.tools.map(tool => tool.function.name);
  for (const name of memoryTools) assert.ok(names.includes(name), "Missing " + name);
  const system = first.messages.filter(m => ["system", "developer"].includes(m.role));
  const messages = JSON.parse(readFileSync(join(home.agent, "messages.json"), "utf8"));
  assert.ok(JSON.stringify(messages.at(-1)).includes("SHARE-DONE"),
    "Missing final response: " + JSON.stringify(messages.at(-1)) + stderr);
  const results = messages.filter(m => m.role === "toolResult");
  assert.deepEqual(results.map(r => r.toolName), steps.map(([name]) => name));
  for (const result of results) assert.ok(!result.isError, JSON.stringify(result));
  return { system: JSON.stringify(system), messages: JSON.stringify(messages),
    outputs: results.map(r => JSON.stringify(r.content)) };
}

test("Pi and Oh My Pi exchange project and global memories", async t => {
  const manifest = join(roots["oh-my-pi"], "package.json");
  const hint = "Set OCSI_OMP_DIR to an ocsi-oh-my-pi checkout. Expected " + manifest;
  assert.ok(existsSync(manifest), hint);
  assert.equal(JSON.parse(readFileSync(manifest, "utf8")).name, "ocsi-oh-my-pi", hint);
  const { cwd, memory } = guest(t);
  for (const adapter of Object.keys(roots)) {
    writeFileSync(join(memory, adapter + ".json"), JSON.stringify({ autoCapture: false }));
  }

  // Keep the same store across directions, but use different facts and a
  // fresh host process and home each time. Only the store can carry a result.
  const directions = [
    {
      writer: "pi", reader: "oh-my-pi",
      query: "azurite deployment stale manifest and vermilion tooling expired cache",
      localScope: "azurite", globalScope: "vermilion",
      project: "When azurite deployment reports a stale manifest: rebuild the project manifest using the cobalt queue before retrying the release.",
      globalFact: "When vermilion tooling reports an expired cache: refresh the shared cache using the saffron command before repeating the operation.",
    },
    {
      writer: "oh-my-pi", reader: "pi",
      query: "indigo imports amber queue and jade exports delayed checksum",
      localScope: "indigo", globalScope: "jade",
      project: "When indigo imports exhaust the amber queue: restart the batch loader before retrying the operation.",
      globalFact: "When jade exports report a delayed checksum: refresh the digest with the violet utility before submitting the archive.",
    },
  ];
  for (const direction of directions) {
    const { writer, reader, query, localScope, globalScope, project, globalFact } = direction;
    await t.test(writer + " to " + reader, async t => {
      const path = join(cwd, "observations.txt");
      writeFileSync(path, project + "\n" + globalFact);
      const saved = await turn(t, writer, "write", { ...guest(t), cwd }, memory, query, [
        ["read", { path }],
        ["memory_remember", { type: "learning", scope: localScope, status: "settled", content: project }],
        ["memory_remember", { type: "learning", scope: globalScope, status: "settled", content: globalFact, global: true }],
      ]);
      unlinkSync(path);
      assert.ok(saved.outputs[1].includes("Remembered: learning in " + localScope), saved.outputs[1]);
      assert.ok(saved.outputs[2].includes("Remembered: learning in " + globalScope), saved.outputs[2]);

      for (const same of [true, false]) {
        const home = guest(t);
        if (same) home.cwd = cwd;
        const phase = same ? "same project" : "other project";
        const result = await turn(t, reader, phase, home, memory, query, [["memory_recall", { query }]]);
        for (const [label, text] of [["system", result.system], ["recall", result.outputs[0]]]) {
          const observed = phase + " " + label + "\n" + text;
          assert.ok(text.includes(globalFact), "Missing global memory in " + observed);
          if (same) assert.ok(text.includes(project), "Missing project memory in " + observed);
        }
        if (!same) {
          // The reverse reader shares a store with both writers' project facts.
          for (const fact of directions) {
            assert.ok(!result.system.includes(fact.project), "Project leaked into context: " + result.system);
            assert.ok(!result.messages.includes(fact.project), "Project leaked into messages: " + result.messages);
          }
        }
      }
    });
  }
});
