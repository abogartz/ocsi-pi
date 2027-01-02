import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { setImmediate } from "node:timers/promises";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { createPiMemory } from "../src/extension.ts";
import { parseLine } from "../node_modules/opencode-self-improvement/src/core/logfmt/format.ts";
import { loadAll } from "../node_modules/opencode-self-improvement/src/store/files/load.ts";

// Drive Pi's registered callbacks directly so two distinct sessions can
// publish before shutdown. The adapter, capture queue and store are real.
const facts = {
  active: "The nightly archive job keeps fourteen days of tarballs.",
  queued: "The staging importer accepts one hundred requests per minute.",
};
type Session = keyof typeof facts;
const entered = Promise.withResolvers<void>();
const release = Promise.withResolvers<void>();
const generated: Session[] = [];
const callbacks = new Map<string, (event: any, ctx: ExtensionContext) => unknown>();
async function emit(name: string, sid: Session, event: unknown = {}) {
  return callbacks.get(name)!(event, {
    cwd: process.cwd(),
    sessionManager: { getSessionId: () => sid, getEntries: () => [] },
  } as unknown as ExtensionContext);
}

await createPiMemory({
  options: { autoCapture: true },
  capture(ctx) {
    const sid = ctx.sessionManager.getSessionId() as Session;
    return {
      model: { providerID: "fixture", id: "scripted" },
      messages: [{
        role: "user",
        content: `Remember this project fact: ${facts[sid]} We finished reviewing the archive and importer configuration, checked the deployment procedure, and confirmed that this operational constraint should be retained for future maintenance sessions.`,
      }],
      async generateText() {
        generated.push(sid);
        if (sid === "active") {
          entered.resolve();
          await release.promise;
        }
        return JSON.stringify([
          { type: "context", scope: sid, content: facts[sid], status: "settled" },
        ]);
      },
    };
  },
})({
  on(name, handler) {
    callbacks.set(name, handler);
    return () => { callbacks.delete(name); };
  },
  registerTool() {},
  registerCommand() {},
  sendMessage() {},
});

const turns: Promise<unknown>[] = [];
let shutdown: Promise<void> | undefined;
try {
  await emit("session_start", "active");
  for (const sid of ["active", "queued"] as const) {
    await emit("tool_result", sid, {
      toolName: "read", toolCallId: sid + "-read", input: {},
      content: [{ type: "text", text: "observed" }], isError: false,
    });
  }
  const active = emit("agent_settled", "active", { aborted: false });
  turns.push(active);
  await Promise.race([
    entered.promise,
    active.then(() => assert.fail("Active turn settled before generation")),
  ]);
  // agent_settled publishes synchronously, then waits for its capture.
  turns.push(emit("agent_settled", "queued", { aborted: false }));
  let returned = false;
  shutdown = emit("session_shutdown", "active").then(() => { returned = true; });
  await setImmediate();
  assert.equal(returned, false, "Shutdown returned during generation");
  assert.deepEqual(generated, ["active"]);
  release.resolve();
  await shutdown;

  // Inspect receipts at shutdown return, before joining either turn.
  const dir = join(process.env.OPENCODE_MEMORY_DIR!, "evidence");
  const evidence = readdirSync(dir).sort().flatMap(file =>
    readFileSync(join(dir, file), "utf8").split("\n").map(parseLine),
  );
  const finishes = evidence.filter(row => row?.ev === "auto_capture_finish" && row.harness === "pi");
  assert.deepEqual(finishes.map(row => row?.reason), ["completed", "completed"]);
  assert.match(String(finishes[0]?.session), /:active$/);
  assert.match(String(finishes[1]?.session), /:queued$/);
  assert.equal(evidence.some(row =>
    row?.ev === "auto_capture_skipped" && row.reason === "host_shutdown",
  ), false);
  assert.deepEqual(generated, ["active", "queued"]);
  assert.deepEqual((await loadAll()).map(row => row.content).sort(), Object.values(facts).sort());
  await Promise.all(turns);
  console.log("CAPTURE-SHUTDOWN-PASS queued");
} finally {
  release.resolve();
  await Promise.allSettled([shutdown ?? emit("session_shutdown", "active"), ...turns]);
}
