import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  ADAPTER_API_VERSION,
  type MemoryTool,
  setupMemory,
} from "opencode-self-improvement/host";
import { memoryStatusPaths } from "opencode-self-improvement/status";
import { piCapabilities } from "../src/capabilities.ts";
import { createPiCapture } from "../src/capture.ts";

test("a full capture queue coalesces duplicates and reports only the dropped turn", async (t) => {
  const capture = createPiCapture();
  const root = mkdtempSync(join(tmpdir(), "pi-queue-"));
  const previous = process.env.OPENCODE_MEMORY_DIR;
  process.env.OPENCODE_MEMORY_DIR = root;
  t.after(() => {
    capture.close();
    if (previous === undefined) delete process.env.OPENCODE_MEMORY_DIR;
    else process.env.OPENCODE_MEMORY_DIR = previous;
    rmSync(root, { recursive: true, force: true });
  });

  const binding = {
    messages: [{ role: "user", content: "original" }],
    model: { providerID: "test", id: "test" },
    async generateText(): Promise<string> {
      throw new Error("queue test must not invoke a model");
    },
  };

  // Leave the generator suspended at its first yield. The active session
  // does not consume one of the 64 waiting slots.
  const events = capture.host.turnEndEvents!(t.signal)[Symbol.asyncIterator]();
  const first = events.next();
  const active = capture.publish("active", binding);
  assert.equal((await first).value.sessionID, "active");
  const ids = Array.from({ length: 64 }, (_, i) => `waiting-${i}`);
  const pending = ids.map((id) => capture.publish(id, binding));
  const duplicate = capture.publish("waiting-0", {
    ...binding,
    messages: [{ role: "user", content: "replacement" }],
  });
  assert.equal(duplicate, pending[0]);
  const overflow = capture.publish("overflow", binding);

  const { evidence } = memoryStatusPaths();
  const drops = readdirSync(evidence)
    .filter((file) => file.endsWith(".logfmt"))
    .flatMap((file) => readFileSync(join(evidence, file), "utf8").split("\n"))
    .filter((line) => /^ev=auto_capture_skipped\s/.test(line));
  assert.equal(drops.length, 1);
  assert.match(drops[0], /\bsid=overflow(?:\s|$)/);
  assert.match(drops[0], /\bharness=pi(?:\s|$)/);
  assert.match(drops[0], /\breason=queue_full(?:\s|$)/);

  await overflow;
  for (const id of ids) {
    assert.equal((await events.next()).value.sessionID, id);
    if (id === "waiting-0") {
      const transcript = await capture.host.readTranscript!(id);
      assert.equal(transcript?.[0]?.text, "original");
    }
  }
  const end = events.next();
  capture.close();
  assert.equal((await end).done, true);
  await Promise.all([active, ...pending]);

  // Read the drop through the real tool without starting a second consumer.
  let status: MemoryTool | undefined;
  const runtime = await setupMemory(
    {
      apiVersion: ADAPTER_API_VERSION,
      harness: "pi",
      capabilities: piCapabilities,
      capture: { subscribedEvents: [] },
      tools: {
        directories: {},
        async registerTools(register) {
          register({
            add(tool) {
              if (tool.name === "memory_status") status = tool;
            },
          });
        },
      },
      lifecycle: {
        async register() {
          return { async dispose() {} };
        },
      },
    },
    { directory: root, options: { autoCapture: false } },
  );
  try {
    assert.ok(status);
    const report = await status.execute({});
    assert.match(report.content, /queue_full .*capture queue was full.*dropped/);
  } finally {
    await runtime.dispose();
  }
});
