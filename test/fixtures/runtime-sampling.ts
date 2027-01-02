import assert from "node:assert/strict";
import { installPiMemory } from "../../src/runtime.ts";

const trigger = process.argv[2];
const events = new Map<string, Function>();
const requests: unknown[] = [];
const messages = [
  {
    role: "user",
    content:
      "Remember that our archive job keeps fourteen days of tarballs in the nightly backup directory. Use the batch importer in staging first and run the verification script before the regular deployment starts.",
  },
  {
    role: "assistant",
    content:
      "I verified the archive procedure for the staging environment and confirmed the import succeeded.",
  },
];
const ctx = {
  cwd: process.cwd(),
  model: { provider: "test", id: "vendor/model", api: "openai-completions" },
  sessionManager: {
    getSessionId: () => trigger,
    getBranch: () => messages.map((message) => ({ type: "message", message })),
  },
  modelRegistry: {
    streamSimple(model: unknown, _context: unknown, options: any) {
      requests.push(
        options.onPayload?.({ temperature: options.temperature }, model),
      );
      return {
        result: async () => ({
          stopReason: "stop",
          content: [{ type: "text", text: "[]" }],
        }),
      };
    },
  },
};
await installPiMemory(
  {
    on(name: string, handler: Function) {
      events.set(name, handler);
    },
    registerTool() {},
    registerCommand() {},
    sendMessage() {},
  } as never,
  { compaction: async () => undefined },
);
const emit = (event: string, data = {}) => events.get(event)!(data, ctx);
await emit("session_start");
try {
  if (trigger === "session_compact") {
    await emit("session_before_compact", {
      preparation: { messagesToSummarize: messages, turnPrefixMessages: [] },
      signal: new AbortController().signal,
    });
    ctx.model = { ...ctx.model, id: "changed" };
  }
  await emit(trigger);
} finally {
  await emit("session_shutdown");
}
assert.deepEqual(requests, [{ temperature: 0, top_p: 0.7 }]);
