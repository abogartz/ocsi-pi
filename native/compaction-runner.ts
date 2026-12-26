import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import type { ExtensionFactory } from "@earendil-works/pi-coding-agent";
import { createPiMemory } from "../src/extension.ts";
import { appendMemory } from "../node_modules/opencode-self-improvement/src/store/files/append.ts";
import { loadAll } from "../node_modules/opencode-self-improvement/src/store/files/load.ts";
import { resolveRepo } from "../node_modules/opencode-self-improvement/src/identity/repokey.ts";
import { readEvidenceLog, waitForCapture } from "./evidence.ts";
import { openSession } from "./session.ts";
import {
  createAssistantMessageEventStream,
  type AssistantMessage,
} from "@earendil-works/pi-ai";

import { startProvider } from "./provider.mjs";

const [cwd, agentDir, scenario] = process.argv.slice(2);
const OWN =
  "The azurite release requires the cobalt manifest before deployment.";
const GLOBAL = "Keep the amber checklist available when reviewing a release.";
const FOREIGN = "The vermilion project uses the saffron staging queue.";
const FACT = "The nightly archive job keeps fourteen days of tarballs.";
const ORIGINAL_REPLY = "Verified the archive policy. The implementation is ready.";
const RETAINED_REPLY = "The follow-up discussion is complete.";
const SUMMARY = "Summary only: the archive policy has been verified.";
const capturing = scenario.startsWith("capture");
const captureRequests: string[] = [];
const summaries: unknown[] = [];
const turns = [
  { tool_calls: [{ index: 0, id: "read-archive", type: "function", function: {
    name: "read", arguments: JSON.stringify({ path: join(cwd, "archive.txt") }),
  } }] },
  ...(scenario === "repeated" ? [
    { tool_calls: [{ index: 0, id: "write-tracked", type: "function", function: {
      name: "write", arguments: JSON.stringify({
        path: join(cwd, "earlier-edited.ts"), content: "export const ready = true;",
      }),
    } }] },
  ] : []),
  { content: ORIGINAL_REPLY },
];
const model = await startProvider(request => {
  if (request.tools?.length)
    return turns.shift() ?? { content: RETAINED_REPLY };
  const body = JSON.stringify(request);
  if (body.includes("You mine one coding-agent session transcript")) {
    captureRequests.push(body);
    return { content: captureRequests.length === 1 ? "[]" : JSON.stringify([
      { type: "context", scope: "batch", content: FACT, status: "settled" },
    ]) };
  }
  summaries.push(request);
  return { content: SUMMARY };
});
const memory = createPiMemory({
  options: {
    autoCapture: capturing,
    captureOnCompact: scenario !== "capture-disabled",
  },
});
const other: ExtensionFactory = (pi) => {
  if (scenario === "cancel" || scenario === "capture-cancelled")
    pi.on("session_before_compact", async () => ({ cancel: true }));
  if (scenario === "override")
    pi.on("session_before_compact", async (event) => ({
      compaction: {
        summary: "CUSTOM-SUMMARY",
        firstKeptEntryId: event.preparation.firstKeptEntryId,
        tokensBefore: event.preparation.tokensBefore,
      },
    }));
};
const { session, runtime } = await openSession(
  cwd,
  agentDir,
  model.baseUrl,
  { extensions: [memory, other], retry: scenario === "retry" },
).catch(error => {
  model.close();
  throw error;
});
try {
  await Bun.write(join(cwd, "archive.txt"), FACT);
  await session.prompt(
    `COMPACT::turn We finished the archive change. Remember that ${FACT} The batch importer respects the staging rate limit per key, which matters while wiring the importer tooling.`,
  );
  if (capturing) {
    await waitForCapture(1);
    assert.equal(captureRequests.length, 1);
  }
  // Pi keeps the latest assistant reply out of the compacted prefix. Give
  // the first reply a following turn so it must appear in capture evidence.
  if (scenario === "capture")
    await session.prompt("COMPACT::followup Acknowledge the handoff.");
  if (scenario !== "empty") {
    const foreign = join(agentDir, "foreign");
    mkdirSync(foreign);
    for (const [content, repo] of [
      [OWN, resolveRepo(cwd).key],
      [GLOBAL, "global"],
      [FOREIGN, resolveRepo(foreign).key],
    ])
      await appendMemory({
        type: "context",
        scope: "release",
        content,
        repo,
        status: "settled",
      });
  }
  assert.ok(!JSON.stringify(session.messages).includes(OWN));
  summaries.length = 0;
  let summaryAttempts = 0;
  if (scenario === "retry" || scenario === "routing") {
    const originalStream = session.agent.streamFunction;
    session.agent.streamFunction = (model, context, options) => {
      summaryAttempts++;
      assert.ok(
        JSON.stringify(context).includes(OWN),
        "every summary attempt retains memory anchors",
      );
      assert.equal(model.id, "scripted");
      assert.equal(
        options?.apiKey,
        "fake-key",
        "native summary auth reaches a custom agent stream",
      );
      if (scenario === "retry" && summaryAttempts === 1) {
        const stream = createAssistantMessageEventStream();
        const error: AssistantMessage = {
          role: "assistant",
          content: [],
          api: model.api,
          provider: model.provider,
          model: model.id,
          timestamp: Date.now(),
          stopReason: "error",
          errorMessage: "terminated",
          usage: {
            input: 0,
            output: 0,
            cacheRead: 0,
            cacheWrite: 0,
            totalTokens: 0,
            cost: {
              input: 0,
              output: 0,
              cacheRead: 0,
              cacheWrite: 0,
              total: 0,
            },
          },
        };
        stream.push({ type: "error", reason: "error", error });
        stream.end(error);
        return stream;
      }
      return originalStream(model, context, options);
    };
  }
  if (scenario === "cancel" || scenario === "capture-cancelled") {
    const before = JSON.stringify(session.messages);
    await assert.rejects(session.compact("CALLER-FOCUS"), /cancel/i);
    assert.equal(summaries.length, 0);
    assert.equal(JSON.stringify(session.messages), before);
    assert.equal(
      readEvidenceLog().filter((row) => row.ev === "t2_compaction").length,
      0,
    );
  } else {
    const result = await session.compact(
      "CALLER-FOCUS: keep the outstanding operator request.",
    );
    assert.equal(
      readEvidenceLog().filter((row) => row.ev === "t2_compaction").length,
      1,
    );
    if (scenario === "override") {
      assert.equal(result.summary, "CUSTOM-SUMMARY");
      assert.equal(summaries.length, 0);
    }
    const sent = JSON.stringify(summaries);
    if (scenario !== "override") assert.ok(sent.includes("CALLER-FOCUS"));
    assert.ok(!sent.includes(FOREIGN));
    assert.equal(
      sent.includes(OWN),
      scenario !== "empty" && scenario !== "override",
    );
    assert.equal(
      sent.includes(GLOBAL),
      scenario !== "empty" && scenario !== "override",
    );
    if (scenario === "retry") assert.equal(summaryAttempts, 2);
    if (scenario === "routing") assert.equal(summaryAttempts, 1);
    if (scenario === "repeated") {
      const previous = session.sessionManager
        .getBranch()
        .findLast((e) => e.type === "compaction");
      assert.ok(previous?.type === "compaction");
      assert.equal(
        previous.fromHook,
        false,
        "native summarization must retain native tracking",
      );
      // Exercise restoration from summaries produced by the older adapter too.
      previous.fromHook = true;
      const priorDetails = previous.details as {
        readFiles: string[];
        modifiedFiles: string[];
      };
      assert.ok(
        priorDetails.readFiles.some((file) => file.endsWith("archive.txt")),
      );
      assert.ok(
        priorDetails.modifiedFiles.some((file) =>
          file.endsWith("earlier-edited.ts"),
        ),
      );
      await session.prompt(
        "COMPACT::second Discuss the deployment checklist without reading any files.",
      );
      const second = await session.compact(
        "Keep the outstanding operator request.",
      );
      const details = second.details as {
        readFiles: string[];
        modifiedFiles: string[];
      };
      assert.ok(details.readFiles.some((file) => file.endsWith("archive.txt")));
      assert.ok(
        details.modifiedFiles.some((file) =>
          file.endsWith("earlier-edited.ts"),
        ),
      );
    }
  }
  await runtime.dispose();
  if (capturing) {
    const expected = scenario === "capture";
    assert.equal(captureRequests.length, expected ? 2 : 1);
    assert.deepEqual(
      readEvidenceLog().filter(row => row.ev === "auto_capture_finish").map(row => row.trigger),
      expected ? ["idle", "compaction"] : ["idle"],
    );
    assert.equal(
      (await loadAll()).some((row) => row.content === FACT),
      expected,
    );
    if (expected) {
      const request = JSON.parse(captureRequests[1]);
      const prompt = request.messages
        .map((m: { content: unknown }) =>
          typeof m.content === "string" ? m.content : JSON.stringify(m.content),
        )
        .join("\n");
      const transcript = prompt
        .split(/(?:Session work[^\n]*|Transcript):\n/)
        .at(-1)!;
      assert.notEqual(
        transcript,
        prompt,
        "capture must identify the original evidence section",
      );
      assert.ok(transcript.includes(FACT));
      assert.ok(transcript.includes(ORIGINAL_REPLY));
      assert.ok(!transcript.includes(RETAINED_REPLY));
      assert.ok(!transcript.includes(SUMMARY));
      assert.ok(
        !transcript.includes(OWN),
        "anchors may occur in known memories, never the source transcript",
      );
    }
  }
  console.log(`COMPACTION-PASS ${scenario}`);
} finally {
  try {
    await runtime.dispose();
  } finally {
    model.close();
  }
}
