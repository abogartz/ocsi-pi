import assert from "node:assert/strict";
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { delimiter, dirname, join } from "node:path";
import test from "node:test";
import { run } from "./child.mjs";
import { guest } from "./guest.mjs";
import { configureCli, memoryTools, provider } from "./provider.mjs";

test("the Node launcher starts with the plugin installed: session alive, memory ON", async t => {
  const home = guest(t);
  const { env } = home;
  env.PATH = dirname(process.execPath) + delimiter + env.PATH;
  const root = join(import.meta.dirname, "..");
  const cli = [process.execPath, join(root, "node_modules/@earendil-works/pi-coding-agent/dist/bundle/cli.js")];
  const archive = join(env.HOME, "adapter.tgz");
  const consumer = join(env.HOME, "consumer");
  mkdirSync(consumer);
  writeFileSync(join(consumer, "package.json"), JSON.stringify({ private: true, type: "module" }));

  // Packing and Pi install took under 4s locally. A cold dependency
  // install took 66s on Windows, so give that step a separate 180s limit.
  await run("Node launcher pack", ["bun", "pm", "pack", "--filename", archive],
    { cwd: root, env }, 30_000);
  await run("Node launcher add archive", ["bun", "add", "--ignore-scripts", archive],
    { cwd: consumer, env }, 180_000);
  const installed = join(consumer, "node_modules", "ocsi-pi");
  await run("Node launcher Pi install", [...cli, "install", installed], home, 30_000);

  const token = `node-grounded-${Date.now()}`;
  const content = `When a Pi session runs on Node, the store is writable: ${token}.`;
  const path = join(home.cwd, "ground.txt");
  writeFileSync(path, `ground token: ${token}\n`);
  const steps = [
    ["node-read", "read", { path }],
    ["node-remember", "memory_remember", {
      type: "learning", scope: "pi-node", content,
    }],
  ];
  const requests = [];
  const baseUrl = await provider(t, request => {
    const step = steps[requests.length];
    requests.push(request);
    if (!step) return { content: "NODE-OK" };
    const [id, name, args] = step;
    return { tool_calls: [{ index: 0, id, type: "function",
      function: { name, arguments: JSON.stringify(args) } }] };
  });
  configureCli(home, baseUrl);
  // Use the registry test's 90s watchdog for a full CLI turn. Other Pi
  // turns have taken almost 24s under load on Windows.
  const { stdout, stderr } = await run("Node launcher turn", [
    ...cli, "--no-skills", "--no-session", "--model", "fixture/scripted",
    "--system-prompt", "You are an AI agent. Follow the requested tool calls.",
    "--mode", "json", "--print", "NODELAUNCH::turn reply with exactly NODE-OK",
  ], home, 90_000);

  assert.doesNotMatch(stderr, /disabled/i);
  // The prompt itself contains NODE-OK. Check the assistant's actual reply.
  const events = stdout.trim().split(/\r?\n/).map(line => JSON.parse(line));
  const final = events.filter(e => e.type === "message_end" && e.message.role === "assistant").at(-1);
  assert.equal(final?.message.content.at(-1)?.text, "NODE-OK", stdout + stderr);
  const offered = (requests[0]?.tools ?? []).map(tool => tool.function.name);
  assert.ok(offered.length > 0, JSON.stringify(requests).slice(0, 500));
  for (const name of memoryTools) assert.ok(offered.includes(name), `missing ${name} from ${offered}`);
  const results = events.filter(e => e.type === "tool_execution_end");
  assert.deepEqual(results.map(e => [e.toolName, e.isError]), [
    ["read", false], ["memory_remember", false],
  ], stdout + stderr);
  assert.ok(JSON.stringify(results[0].result).includes(token), stdout + stderr);

  const files = readdirSync(home.memory);
  const rows = files.filter(name => /^\d{4}-\d{2}-\d{2}\.logfmt$/.test(name))
    .flatMap(name => readFileSync(join(home.memory, name), "utf8").split("\n"));
  assert.ok(rows.some(line => line.includes("type=learning") && line.includes(content)),
    `learning ${token} not found in store; files: ${files}`);
});
