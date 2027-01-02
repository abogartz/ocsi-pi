// The capture binding must be in scope when agent_end reports usage, because
// the cadence pass starts there. A binding that cannot be built must not cost
// the turn its usage receipt or stop a compaction.
import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createPiMemory } from "../src/extension.ts";
import type { PiMemoryConfig } from "../src/runtime.ts";

const FACT =
  "Remember this project fact: the nightly archive job keeps fourteen days of tarballs, and that retention window is a deliberate operational constraint. We reviewed the archive and importer configuration, checked the deployment procedure, and confirmed the constraint should be kept for future maintenance sessions.";

/** Resolves when `count` capture requests have reached the provider. */
function provider() {
  const prompts: string[] = [];
  const waiting: { count: number; resolve: () => void }[] = [];
  return {
    prompts,
    received(count: number): Promise<void> {
      if (prompts.length >= count) return Promise.resolve();
      return new Promise((resolve, reject) => {
        const watchdog = setTimeout(
          () =>
            reject(
              new Error(
                `provider saw ${prompts.length} of ${count} capture requests`,
              ),
            ),
          10_000,
        );
        waiting.push({
          count,
          resolve() {
            clearTimeout(watchdog);
            resolve();
          },
        });
      });
    },
    registry: {
      find: (providerID: string, id: string) =>
        providerID === "fixture" && id === "scripted"
          ? { provider: "fixture", id: "scripted" }
          : undefined,
      streamSimple(_model: unknown, context: any) {
        prompts.push(context.messages[0].content);
        for (const entry of waiting)
          if (prompts.length >= entry.count) entry.resolve();
        return {
          result: async () => ({
            stopReason: "stop",
            content: [{ type: "text", text: "[]" }],
          }),
        };
      },
    },
  };
}

async function install(
  t: TestContext,
  options: Record<string, unknown>,
  registry: unknown,
  compaction?: PiMemoryConfig["compaction"],
) {
  const root = mkdtempSync(join(tmpdir(), "ocsi-pi-binding-"));
  const previous = process.env.OPENCODE_MEMORY_DIR;
  const previousConfig = process.env.PI_MEMORY_CONFIG;
  process.env.OPENCODE_MEMORY_DIR = join(root, "memory");
  delete process.env.PI_MEMORY_CONFIG;
  const warnings = t.mock.method(console, "warn", () => {});
  const handlers = new Map<string, (event: unknown, ctx: unknown) => unknown>();
  const entries: Record<string, unknown>[] = [];
  const ctx = {
    cwd: root,
    model: undefined,
    signal: undefined as AbortSignal | undefined,
    modelRegistry: registry,
    sessionManager: {
      getSessionId: () => "session",
      getEntries: () => entries,
      getBranch: () => entries,
    },
  };
  t.after(async () => {
    try {
      await handlers.get("session_shutdown")?.({}, ctx);
    } finally {
      if (previous === undefined) delete process.env.OPENCODE_MEMORY_DIR;
      else process.env.OPENCODE_MEMORY_DIR = previous;
      if (previousConfig === undefined) delete process.env.PI_MEMORY_CONFIG;
      else process.env.PI_MEMORY_CONFIG = previousConfig;
      rmSync(root, { recursive: true, force: true });
    }
  });
  await createPiMemory({
    // The seat gate keeps its database open until the process exits, and
    // Windows cannot delete an open file.
    options: { captureSeatLimit: 0, ...options },
    ...(compaction ? { compaction } : {}),
  })({
    on: (name: string, handler: (event: unknown, ctx: unknown) => unknown) => {
      handlers.set(name, handler);
      return () => handlers.delete(name);
    },
    registerTool() {},
    registerCommand() {},
    sendMessage() {},
  } as never);
  const fire = async (name: string, event: unknown = {}) =>
    handlers.get(name)!(event, ctx);
  await fire("session_start");
  const evidence = (event: string) => {
    const dir = join(root, "memory", "evidence");
    if (!existsSync(dir)) return [];
    return readdirSync(dir)
      .filter((file) => file.endsWith(".logfmt"))
      .flatMap((file) => readFileSync(join(dir, file), "utf8").split("\n"))
      .filter((line) => line.startsWith(`ev=${event} `));
  };
  /** Pi keeps the run's signal during agent_end and clears it before settling. */
  const end = async (signal = new AbortController().signal) => {
    ctx.signal = signal;
    await fire("agent_end", {
      messages: entries.slice(-2).map((entry) => entry.message),
    });
    ctx.signal = undefined;
  };
  return {
    fire,
    end,
    evidence,
    warnings,
    /** One completed exchange: a user message and an assistant with usage. */
    exchange(text: string, input: number, stopReason = "stop") {
      entries.push(
        { type: "message", message: { role: "user", content: text } },
        {
          type: "message",
          message: {
            role: "assistant",
            stopReason,
            content: [{ type: "text", text: "Noted." }],
            usage: { input, cacheRead: 0, cacheWrite: 0, output: 5 },
          },
        },
      );
    },
  };
}

test("the default cadence counts five distinct usage reports", async (t) => {
  const model = provider();
  const pi = await install(t, { captureModel: "fixture/scripted" }, model.registry);
  for (let i = 1; i <= 4; i++) {
    pi.exchange(`Report ${i}. ${FACT}`, 100);
    await pi.end();
  }
  // Replaying the fourth cumulative total must not advance the cadence.
  await pi.end();
  pi.exchange("The fifth report adds an importer requirement.", 100);
  await pi.end();
  await model.received(1);
  assert.match(model.prompts[0], /fifth report/);
  assert.equal(pi.evidence("auto_capture_start").length, 1);
});

test("a failed snapshot does not print host data or interrupt usage", async (t) => {
  const pi = await install(t, { captureModel: "fixture/scripted" }, {
    find: () => ({
      provider: "fixture",
      id: "scripted",
      get metadata() { throw new Error("private host detail"); },
    }),
  });
  pi.exchange(FACT, 100);
  await pi.end();
  assert.equal(pi.evidence("session_usage").length, 1);
  assert.equal(pi.warnings.mock.callCount(), 1);
  assert.doesNotMatch(String(pi.warnings.mock.calls[0].arguments), /private host detail/);
});

test("every Nth usage report captures the current transcript", async (t) => {
  const model = provider();
  const pi = await install(
    t,
    { captureModel: "fixture/scripted", captureEveryNTurns: 2 },
    model.registry,
  );
  pi.exchange(FACT, 100);
  await pi.end();
  assert.deepEqual(pi.evidence("auto_capture_start"), []);
  pi.exchange("The importer runs after the archive job.", 200);
  await pi.end();
  await model.received(1);
  assert.match(model.prompts[0], /fourteen days of tarballs/);
  assert.match(model.prompts[0], /importer runs after the archive job/);
  const starts = pi.evidence("auto_capture_start");
  assert.equal(starts.length, 1);
  assert.match(starts[0], / trigger=turn /);
  assert.match(starts[0], / model=fixture\/scripted /);
});

test("autoCapture off or a zero cadence reports usage without binding a capture model", async (t) => {
  for (const options of [
    { autoCapture: false, captureEveryNTurns: 1 },
    { captureEveryNTurns: 0 },
  ])
    await t.test(JSON.stringify(options), async (t) => {
      const find = t.mock.fn(() => undefined);
      const pi = await install(
        t,
        { captureModel: "fixture/gone", ...options },
        { find },
      );
      pi.exchange(FACT, 100);
      await pi.end();
      assert.equal(find.mock.callCount(), 0);
      assert.equal(pi.evidence("session_usage").length, 1);
      assert.deepEqual(pi.evidence("auto_capture_skipped"), []);
    });
});

test("a run the user stopped reports usage without starting a capture", async (t) => {
  // Stopping during a tool that ends the run leaves "toolUse" on the message.
  for (const stopReason of ["aborted", "toolUse"])
    await t.test(stopReason, async (t) => {
      const model = provider();
      const pi = await install(
        t,
        { captureModel: "fixture/scripted", captureEveryNTurns: 1 },
        model.registry,
      );
      pi.exchange(FACT, 100, stopReason);
      await pi.end(AbortSignal.abort());
      await pi.fire("agent_settled", { aborted: true });
      assert.equal(pi.evidence("session_usage").length, 1);
      // Settling the next run always captures, after any pass still in flight.
      // A request for the stopped run would arrive first, without the new text.
      pi.exchange("The importer runs after the archive job.", 200);
      await pi.fire("agent_settled", { aborted: false });
      await model.received(1);
      assert.match(model.prompts[0], /importer runs after the archive job/);
    });
});

test("an unavailable capture model keeps usage, records one skip per turn and warns once", async (t) => {
  const pi = await install(
    t,
    { captureModel: "fixture/gone", captureEveryNTurns: 5 },
    provider().registry,
  );
  for (const input of [111, 222]) {
    pi.exchange(FACT, input);
    await pi.end();
    await pi.fire("agent_settled", { aborted: false });
  }
  const receipts = pi.evidence("session_usage");
  assert.equal(receipts.length, 2);
  assert.match(receipts[0], / input=111 /);
  const skips = pi.evidence("auto_capture_skipped");
  assert.equal(skips.length, 2);
  for (const line of skips) assert.match(line, / reason=binding_unavailable\b/);
  assert.deepEqual(
    pi.warnings.mock.calls.map((call) => call.arguments),
    [
      [
        "[opencode-self-improvement] auto-capture skipped: Pi capture model or transcript is unavailable (warned once)",
      ],
    ],
  );
});

test("an unavailable capture model does not stop compaction from being prepared", async (t) => {
  const prepared = t.mock.fn(async () => undefined);
  const pi = await install(
    t,
    { captureModel: "fixture/gone" },
    provider().registry,
    prepared as never,
  );
  pi.exchange(FACT, 100);
  await pi.fire("session_before_compact", {
    signal: new AbortController().signal,
    preparation: { messagesToSummarize: [], turnPrefixMessages: [] },
    branchEntries: [],
  });
  assert.equal(prepared.mock.callCount(), 1);
  assert.equal(pi.evidence("auto_capture_skipped").length, 1);
});
