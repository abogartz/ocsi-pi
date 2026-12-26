import assert from "node:assert/strict";
import { createPiMemory } from "../src/extension.ts";
import { openSession } from "./session.ts";

const [agentDir, baseUrl, scenario] = process.argv.slice(2);
const memory = createPiMemory({ options: { autoCapture: false } });
let loads = 0;
const opened = await openSession(process.cwd(), agentDir, baseUrl, {
  extensions: [pi => {
    loads++;
    return memory(pi);
  }],
  persistent: true,
});

async function turn(...tools: string[]) {
  // The runtime replaces its session on new, resume and fork.
  const { session } = opened;
  const offset = session.messages.length;
  await session.prompt("LIFE::turn azurite deployment stale manifest cobalt queue");
  const messages = session.messages.slice(offset);
  assert.ok(JSON.stringify(messages.at(-1)).includes("LIFE-DONE"));
  const results = messages.filter(m => m.role === "toolResult");
  assert.deepEqual(results.map(m => m.toolName), tools);
  for (const result of results) assert.ok(!result.isError, JSON.stringify(result));
  return results.map(m => JSON.stringify(m.content));
}

async function expectBlocked() {
  const [result] = await turn("memory_remember");
  assert.match(result, /Write blocked at GATE/);
}

try {
  const [, saved] = await turn("read", "memory_remember");
  assert.match(saved, /Remembered: learning in azurite/);
  const manager = opened.session.sessionManager;
  const id = manager.getSessionId();
  const user = manager.getEntries().find(e => e.type === "message" && e.message.role === "user");
  assert.ok(user);
  if (scenario === "new-resume") {
    const file = manager.getSessionFile();
    assert.ok(file);
    assert.equal((await opened.runtime.newSession()).cancelled, false);
    assert.notEqual(opened.session.sessionManager.getSessionId(), id);
    await expectBlocked();
    assert.equal((await opened.runtime.switchSession(file)).cancelled, false);
    assert.equal(opened.session.sessionManager.getSessionId(), id);
  } else if (scenario === "fork") {
    assert.equal((await opened.runtime.fork(user.id)).cancelled, false);
    assert.notEqual(opened.session.sessionManager.getSessionId(), id);
  } else if (scenario === "tree") {
    assert.equal((await opened.session.navigateTree(user.id)).cancelled, false);
    assert.equal(opened.session.sessionManager.getLeafId(), user.parentId);
    assert.equal(opened.session.sessionManager.getSessionId(), id);
  } else if (scenario === "reload") {
    const before = loads;
    await opened.session.reload();
    assert.equal(loads, before + 1, "Reload should reinstall the memory extension");
    assert.equal(opened.session.sessionManager.getSessionId(), id);
  } else throw new Error("Unknown scenario: " + scenario);
  await expectBlocked();
  await turn("memory_recall");
} finally {
  await opened.runtime.dispose();
}
console.log(`LIFECYCLE-PASS ${scenario}`);
