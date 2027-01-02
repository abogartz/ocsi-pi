import assert from "node:assert/strict";
import { join } from "node:path";
import type { ExtensionFactory } from "@earendil-works/pi-coding-agent";
import { createPiMemory } from "../src/extension.ts";
import { parseLine } from "../node_modules/opencode-self-improvement/src/core/logfmt/format.ts";
import { captureLagLines } from "../node_modules/opencode-self-improvement/src/status/metrics.ts";
import { summarizeHarnessActivity } from "../node_modules/opencode-self-improvement/src/status/harness-stats.ts";
import { openSession } from "./session.ts";

const [agentDir, baseUrl, phase] = process.argv.slice(2);
const manifest = join(agentDir, "usage-session.json");
const saved = phase === "resume" ? await Bun.file(manifest).json() : undefined;
const updates: number[] = [];
let cancel = false;
const entered = Promise.withResolvers<void>();
const release = Promise.withResolvers<void>();
const probe: ExtensionFactory = async (pi) => {
  await createPiMemory({ options: { autoCapture: false } })(pi);
  pi.on("message_update", async ({ message }) => {
    if (message.role === "assistant") updates.push(message.usage.input);
  });
  pi.on("before_agent_start", async () => {
    if (cancel) {
      entered.resolve();
      await release.promise;
    }
  });
};
const matchingReceipts = async (id: string) => (await captureLagLines()).map(parseLine).filter(
  row => row?.ev === "session_usage" && row.harness === "pi" && row.session === id &&
    Number(row.input) === 222 && Number(row.output) === 44 && Number(row.reasoning) === 6,
).length;
const prior = saved ? await matchingReceipts(saved.id) : 0;
const { session, runtime } = await openSession(process.cwd(), agentDir, baseUrl, {
  extensions: [probe],
  persistent: true,
  sessionFile: saved?.file,
});
const stats = async () =>
  summarizeHarnessActivity(await captureLagLines(), []).harnesses.find(
    (group) => group.harness === "pi",
  )?.usage;

try {
  if (phase === "write") {
    assert.equal(await stats(), null);
    for (let turn = 1; turn <= 2; turn++) {
      updates.length = 0;
      await session.prompt("USAGE::turn finish this response");
      assert.ok(updates.includes(turn === 1 ? 100 : 122), "Expected token-bearing update");
      const usage = await stats();
      assert.equal(usage?.sessions, 1);
      assert.equal(usage?.input, turn === 1 ? 100 : 222);
      assert.equal(usage?.output, turn === 1 ? 20 : 44);
      assert.equal(usage?.reasoning, turn === 1 ? 4 : 6);
    }
    const before = await stats();
    const id = session.sessionManager.getSessionId();
    const recorded = await matchingReceipts(id);
    cancel = true;
    const prompting = session.prompt("USAGE::turn cancel before sending");
    await Promise.race([
      entered.promise,
      prompting.then(() => assert.fail("Prompt finished before preparation")),
    ]);
    const aborting = session.abort();
    release.resolve();
    await Promise.all([prompting, aborting]);
    assert.ok((await matchingReceipts(id)) > recorded, "Missing cancellation usage receipt");
    assert.deepEqual(await stats(), before);
    await Bun.write(manifest, JSON.stringify({
      file: session.sessionManager.getSessionFile(),
      id,
      stats: before,
    }));
  } else {
    assert.equal(session.sessionManager.getSessionId(), saved.id);
    assert.ok(prior > 0 && (await matchingReceipts(saved.id)) > prior, "Missing resumed usage receipt");
    assert.deepEqual(
      session.messages.flatMap(m => m.role === "assistant" ? [m.stopReason] : []),
      ["stop", "stop", "aborted"],
    );
    assert.deepEqual(await stats(), saved.stats);
    const previous = session.sessionManager.getLeafId();
    await session.prompt("/memory-report");
    // The status command can render a transcript-only entry without adding a model message.
    const report = session.sessionManager.getBranch().at(-1);
    assert.ok(
      (report?.type === "custom" && report.customType === "ocsi:memory-status") ||
      (report?.type === "custom_message" && report.customType === "memory-report"),
    );
    assert.notEqual(report.id, previous);
    assert.match(
      String(report.type === "custom" ? report.data : report.content),
      /pi: credited retrievals.*\n\s*reported session tokens: input 222\b.*output 44 \/ reasoning 6\b/,
    );
    await session.prompt("USAGE::resume continue after restart");
    const resumed = await stats();
    assert.equal(resumed?.sessions, 1);
    assert.equal(resumed?.input, 300);
    assert.equal(resumed?.output, 60);
    assert.equal(resumed?.reasoning, 7);
  }
} finally {
  release.resolve();
  await runtime.dispose();
}
console.log(`USAGE-PASS ${phase}`);
