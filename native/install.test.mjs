import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { guest } from "./guest.mjs";
import { run } from "./child.mjs";
import { configureCli, provider } from "./provider.mjs";

test("README registry install offers memory_recall after restart", async t => {
  const home = guest(t);
  const cli = [process.execPath, join(import.meta.dirname, "../node_modules/@earendil-works/pi-coding-agent/dist/bundle/cli.js")];
  const page = readFileSync(new URL("../README.md", import.meta.url), "utf8");
  const lines = page.split(/\r?\n/);
  const start = lines.indexOf("```sh");
  assert.ok(start >= 0, "Missing install block");
  // Accept only this registry command. Never execute README text as shell code.
  const command = lines[start + 1];
  assert.equal(command, "pi install npm:ocsi-pi");
  assert.equal(lines[start + 2], "```");
  const args = command.split(" ").slice(1);
  // Initial cold install took 23s on Windows and 4s on Linux. Allow
  // registry retries. The restarted CLI used <4s on both platforms.
  await run("registry install", [...cli, ...args], home, 180_000);
  const tools = new Set();
  const baseUrl = await provider(t, request => {
    for (const tool of request.tools ?? []) tools.add(tool.function?.name);
    return { content: "INSTALL-DONE" };
  });
  configureCli(home, baseUrl);
  const { stdout, stderr } = await run("installed CLI turn", [
    ...cli, "--no-session", "--model", "fixture/scripted",
    "--system-prompt", "You are an AI agent.", "--print", "Confirm installation.",
  ], home, 90_000);
  assert.match(stdout, /INSTALL-DONE/, stderr);
  assert.ok(tools.has("memory_recall"), "Missing memory_recall: " + [...tools] + "\n" + stderr);
});
