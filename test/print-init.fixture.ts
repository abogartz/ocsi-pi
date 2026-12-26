import assert from "node:assert/strict";
import { join } from "node:path";
import { installPiMemory } from "../src/runtime.ts";

const events = new Map();
const commands = new Map();
const messages: { content: unknown }[] = [];
await installPiMemory(
  {
    on: (name, handler) => {
      events.set(name, handler);
      return () => events.delete(name);
    },
    registerCommand: (name, command) => commands.set(name, command.handler),
    registerTool() {},
    sendMessage: (message, options) => {
      assert.equal(options?.triggerTurn, false);
      messages.push(message);
    },
  },
  { options: { autoCapture: false } },
);
const ctx = {
  cwd: join(process.argv[2], "project"),
  sessionManager: { getSessionId: () => "test" },
};
await events.get("session_start")({}, ctx);
try {
  const run = commands.get("repo-init");
  for (const mode of ["print", "print", "json", "rpc", "tui"])
    await run("", { ...ctx, mode });
  assert.equal(messages.length, 5);
  assert.partialDeepStrictEqual(messages[2], {
    customType: "repo-init",
    display: true,
  });
  const repeated = messages[1].content;
  assert.ok(typeof repeated === "string");
  assert.match(repeated, /^Already initialized for .*Nothing to do\.$/);
  for (const message of messages.slice(2))
    assert.equal(message.content, repeated);
} finally {
  await events.get("session_shutdown")({}, ctx);
}
