// Per-call capture sampling: the core options block must reach the Pi
// streamSimple call, in Pi's vocabulary, without changing the knob-absent path.
import test from "node:test";
import assert from "node:assert/strict";
import { bindCompletion } from "../src/completion.ts";
import { createPiCapture } from "../src/capture.ts";

const model = {
  provider: "test",
  id: "test-model",
  api: "openai-completions",
  name: "Test Model",
  baseUrl: "http://127.0.0.1:1",
  input: ["text"],
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  reasoning: false,
  contextWindow: 128000,
  maxTokens: 1024,
};

function recordingRegistry() {
  const calls: Array<{ model: unknown; context: unknown; options: any }> = [];
  const registry = {
    streamSimple: (m: unknown, context: unknown, options: any) => {
      calls.push({ model: m, context, options });
      return {
        result: async () => ({
          stopReason: "stop",
          content: [{ type: "text", text: "captured" }],
        }),
      };
    },
  };
  return { calls, registry };
}

function bindingFor(registry: unknown) {
  const binding = bindCompletion(
    { model, modelRegistry: registry } as never,
    [{ role: "user", content: "hi" }],
  );
  assert.ok(binding, "binding must be built");
  return binding;
}

const signal = new AbortController().signal;

test("knob absent: streamSimple options carry no sampling keys", async () => {
  const { calls, registry } = recordingRegistry();
  const binding = bindingFor(registry);
  const answer = await binding.generateText("p", signal);
  assert.equal(answer, "captured");
  assert.deepEqual(Object.keys(calls[0].options).sort(), [
    "onResponse",
    "sessionId",
    "signal",
  ]);
  assert.equal("temperature" in calls[0].options, false);
  assert.equal("reasoning" in calls[0].options, false);
  assert.equal("samplingParams" in calls[0].options, false);
});

test("temp reaches the call as temperature and as samplingParams", async () => {
  const { calls, registry } = recordingRegistry();
  const binding = bindingFor(registry);
  await binding.generateText("p", signal, { temp: 0 });
  // The named field serves adapters that read it; samplingParams is what
  // actually beats model.samplingParams on the wire (pi-ai merges model
  // sampling params over named request fields).
  assert.equal(calls[0].options.temperature, 0);
  assert.deepEqual(calls[0].options.samplingParams, { temperature: 0 });
  assert.equal("reasoning" in calls[0].options, false);
});

test("non-finite temp is ignored, never sent", async () => {
  const { calls, registry } = recordingRegistry();
  const binding = bindingFor(registry);
  await binding.generateText("p", signal, { temp: Number.NaN });
  await binding.generateText("p", signal, { temp: Number.POSITIVE_INFINITY });
  assert.equal("temperature" in calls[0].options, false);
  assert.equal("samplingParams" in calls[1].options, false);
});

test("thinking off sends no per-call reasoning (Pi disables via absence)", async () => {
  const { calls, registry } = recordingRegistry();
  const binding = bindingFor(registry);
  await binding.generateText("p", signal, { thinking: "off" });
  assert.equal("reasoning" in calls[0].options, false);
  assert.equal("temperature" in calls[0].options, false);
});

test("expressible thinking levels pass through as reasoning", async () => {
  for (const level of ["minimal", "low", "medium", "high", "xhigh", "max"]) {
    const { calls, registry } = recordingRegistry();
    const binding = bindingFor(registry);
    await binding.generateText("p", signal, { thinking: level });
    assert.equal(calls[0].options.reasoning, level);
  }
});

test("unknown thinking value is ignored, capture still succeeds", async () => {
  const { calls, registry } = recordingRegistry();
  const binding = bindingFor(registry);
  const answer = await binding.generateText("p", signal, {
    thinking: "banana",
  });
  assert.equal(answer, "captured");
  assert.equal("reasoning" in calls[0].options, false);
});

test("host generateText forwards the core options block to the binding", async () => {
  const { calls, registry } = recordingRegistry();
  const binding = bindingFor(registry);
  const capture = createPiCapture();
  try {
    const answer = await capture.withBinding(
      "sid-1",
      binding,
      () =>
        capture.host.generateText!({
          sessionID: "sid-1",
          model: { providerID: "test", id: "test-model" },
          prompt: "p",
          signal,
          options: { temp: 0, thinking: "off" },
        }),
    );
    assert.equal(answer, "captured");
    assert.equal(calls[0].options.temperature, 0);
    assert.deepEqual(calls[0].options.samplingParams, { temperature: 0 });
    assert.equal("reasoning" in calls[0].options, false);
  } finally {
    capture.close();
  }
});
