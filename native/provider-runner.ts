import assert from "node:assert/strict";
import { join } from "node:path";
import {
  createAssistantMessageEventStream,
  type AssistantMessage,
} from "@earendil-works/pi-ai";
import type { ExtensionFactory } from "@earendil-works/pi-coding-agent";
import { openSession } from "./session.ts";
import { loadAll } from "../node_modules/opencode-self-improvement/src/store/files/load.ts";
import { readEvidenceLog, waitForCapture } from "./evidence.ts";

const [cwd, agentDir, baseUrl, extensionPath, scenario] =
  process.argv.slice(2);
const fact = "The nightly archive job keeps fourteen days of tarballs.";
const secret = "opaqueFixtureCredential7f35a19cd2b64801";
const realNow = Date.now;
const longSession =
  scenario === "long-session" || scenario === "long-session-delta";
const twoCaptures = scenario === "two-turns" || longSession;
let called = Promise.withResolvers<void>();
const secondFact =
  "The batch importer stops after two retries when the queue returns a rate limit.";
let expectedFact = fact;
let calls = 0;
let ends = 0;
const provider: ExtensionFactory = (pi) => {
  pi.on("agent_end", async (_event, ctx) => {
    ends++;
    if (scenario === "aborted") ctx.abort();
  });
  if (scenario === "continuation")
    pi.on("agent_before_settle", async () => {
      if (ends === 1) {
        assert.equal(calls, 0, "an intermediate loop must not start capture");
        return {
          entries: [
            {
              type: "custom_message",
              customType: "continuation",
              content: "PROVIDER::turn Finish the archive verification.",
              display: false,
            },
          ],
          continue: true,
        };
      }
    });
  pi.registerProvider("capture-fixture", {
    baseUrl: "https://unused.invalid",
    apiKey: secret,
    api: "capture-fixture-api",
    models: [
      {
        id: "capture",
        name: "Capture",
        input: ["text"],
        reasoning: false,
        contextWindow: 128000,
        maxTokens: 4096,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      },
    ],
    streamSimple(model, context) {
      console.log("PROVIDER-STAGE completion");
      calls++;
      assert.equal(model.id, "capture");
      assert.equal(context.messages.length, 1);
      assert.equal(context.messages[0].role, "user");
      assert.ok(JSON.stringify(context.messages[0]).includes(expectedFact));
      if (scenario === "two-turns" && calls === 2)
        assert.ok(!JSON.stringify(context).includes("PROVIDER::turn"));
      if (longSession)
        assert.ok(!JSON.stringify(context).includes("ARCHIVE-EARLY-0 "));
      assert.ok(!JSON.stringify(context).includes("toolsAdded"));
      if (scenario === "continuation")
        assert.ok(JSON.stringify(context).includes("FINAL-PHASE"));
      if (scenario === "throw") {
        called.resolve();
        throw new Error(`Provider transport rejected ${secret}`);
      }
      const stream = createAssistantMessageEventStream();
      const message: AssistantMessage = {
        role: "assistant",
        content: [
          {
            type: "text",
            text: JSON.stringify([
              {
                type: "context",
                scope: "batch",
                content: expectedFact,
                status: "settled",
              },
            ]),
          },
        ],
        api: model.api,
        provider: model.provider,
        model: model.id,
        timestamp: Date.now(),
        stopReason: scenario === "error" ? "error" : "stop",
        errorMessage:
          scenario === "error"
            ? `Capture provider rejected ${secret}`
            : undefined,
        usage: {
          input: 1,
          output: 1,
          cacheRead: 0,
          cacheWrite: 0,
          totalTokens: 2,
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
        },
      };
      stream.push({ type: "start", partial: message });
      if (scenario === "error")
        stream.push({ type: "error", reason: "error", error: message });
      else stream.push({ type: "done", reason: "stop", message });
      stream.end(message);
      called.resolve();
      return stream;
    },
  });
};
await Bun.write(
  process.env.PI_MEMORY_CONFIG!,
  JSON.stringify({
    captureModel: "capture-fixture/capture",
    captureDelta:
      scenario === "two-turns" || scenario === "long-session-delta"
        ? true
        : undefined,
  }),
);
await Bun.write(join(cwd, "archive.txt"), fact);
console.log("PROVIDER-STAGE opening session");
const { session, runtime } = await openSession(cwd, agentDir, baseUrl, {
  extensions: [provider],
  extensionPath,
});
try {
  if (longSession) {
    // A resumed native session retains older branch entries even after compaction.
    // Seed through the host's public session API, then run ordinary native turns.
    for (let i = 0; i < 45; i++) {
      session.sessionManager.appendMessage({
        role: "user",
        content: `ARCHIVE-EARLY-${i} Discuss the completed checkpoint.`,
        timestamp: realNow(),
      });
      session.sessionManager.appendMessage({
        role: "assistant",
        content: [
          { type: "text", text: `Checkpoint ${i} has been discussed.` },
        ],
        api: "openai-completions",
        provider: "fixture",
        model: "scripted",
        stopReason: "stop",
        timestamp: realNow(),
        usage: {
          input: 0,
          output: 0,
          cacheRead: 0,
          cacheWrite: 0,
          totalTokens: 0,
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
        },
      });
    }
    session.agent.state.messages =
      session.sessionManager.buildSessionContext().messages;
  }
  console.log("PROVIDER-STAGE prompting");
  await session.prompt(
    `PROVIDER::turn We finished the archive change. Remember that ${fact} The batch importer respects the staging rate limit per key, which matters while wiring the importer tooling.`,
  );
  if (scenario !== "aborted") {
    await called.promise;
    if (twoCaptures) {
      console.log("PROVIDER-STAGE waiting for first capture receipt");
      await waitForCapture(1);
      assert.ok((await loadAll()).some((row) => row.content === fact));
      if (longSession) {
        await session.compact("Summarize the completed archive work.");
        console.log("PROVIDER-STAGE waiting for compaction receipt");
        await waitForCapture(2);
        assert.ok(
          session.sessionManager
            .getBranch()
            .some((entry) => entry.type === "compaction"),
        );
        assert.ok(
          session.sessionManager
            .getBranch()
            .filter(
              (entry) =>
                entry.type === "message" && entry.message.role === "user",
            ).length > 40,
        );
      }
      // Advance past the shared five-minute capture cooldown without delaying
      // the native host test or resetting its transcript/cursor state.
      Date.now = () => realNow() + 6 * 60_000;
      expectedFact = secondFact;
      called = Promise.withResolvers<void>();
      await session.prompt(
        `PROVIDER::second We finished the batch changes. Remember that ${secondFact} This durable importer setting belongs to the nightly archival pipeline.`,
      );
      await called.promise;
    }
  }
  await runtime.dispose();
  assert.equal(
    calls,
    scenario === "aborted" ? 0 : longSession ? 3 : twoCaptures ? 2 : 1,
  );
  if (scenario === "continuation") assert.equal(ends, 2);
  if (scenario === "aborted") assert.equal(ends, 1);
  assert.deepEqual(
    (await loadAll()).map((row) => row.content).sort(),
    scenario === "error" || scenario === "throw" || scenario === "aborted"
      ? []
      : twoCaptures
        ? [fact, secondFact].sort()
        : [fact],
  );
  if (scenario === "error" || scenario === "throw") {
    // The engine records the same sanitized reason for both unclassified failures.
    const events = readEvidenceLog().filter(row =>
      row.ev === "auto_capture_start" || row.ev === "auto_capture_refused" || row.ev === "auto_capture_finish",
    );
    assert.deepEqual(events.map(row => row.ev), [
      "auto_capture_start", "auto_capture_refused", "auto_capture_finish",
    ]);
    const [start, refused, finish] = events;
    assert.equal(start.model, "capture-fixture/capture");
    assert.ok(start.pass);
    for (const row of [refused, finish]) {
      assert.equal(row.pass, start.pass);
      assert.equal(row.reason, "capture_threw");
    }
  }
  console.log(`PROVIDER-PASS ${scenario}`);
} finally {
  await runtime.dispose();
  Date.now = realNow;
}
