// Per-call capture sampling: the core options block must reach the Pi
// streamSimple call, in Pi's vocabulary, without changing the knob-absent path.
import test from "node:test";
import assert from "node:assert/strict";
import { capturePayload, parseCaptureOptions } from "../src/capture-options.ts";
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
  const binding = bindCompletion({ model, modelRegistry: registry } as never, [
    { role: "user", content: "hi" },
  ]);
  assert.ok(binding, "binding must be built");
  return binding;
}

const signal = new AbortController().signal;

test("padded provider or model IDs warn once and cannot override an exact match", (t) => {
  const warn = t.mock.method(console, "warn", () => {});
  const entries = parseCaptureOptions({
    "p/vendor/m": { temperature: 0 },
    " p/vendor/m": { temperature: 1 },
    "p /vendor/m": { temperature: 1 },
    "p/ vendor/m": { temperature: 1 },
    "p/vendor/m\t": { temperature: 1 },
  });
  assert.deepEqual([...entries], [["p/vendor/m", { temperature: 0 }]]);
  assert.equal(warn.mock.callCount(), 1);
});

test("parse once, warn once without printing values, retain valid entries", (t) => {
  const warn = t.mock.method(console, "warn", () => {});
  const entries = parseCaptureOptions({
    "/no-provider": { temperature: 1 },
    "provider/": { temperature: 1 },
    "no-provider": "private",
    "provider/model": [],
    "provider/vendor/model": { temperature: 0 },
  });
  assert.deepEqual(
    [...entries],
    [["provider/vendor/model", { temperature: 0 }]],
  );
  assert.equal(warn.mock.callCount(), 1);
  assert.doesNotMatch(String(warn.mock.calls[0].arguments), /private/);
});

test("lookup follows the routed model on each call and cannot replace request structure", async () => {
  const { calls, registry } = recordingRegistry();
  const entries = parseCaptureOptions({
    "test/test-model": {
      temperature: 0.3,
      model: "other",
      messages: [],
      tools: [],
      stream: false,
    },
    "other/test-model": { temperature: 0.6 },
  });
  const binding = bindCompletion(
    { model, modelRegistry: registry } as never,
    [],
    undefined,
    entries,
  )!;
  await binding.generateText("p", signal);
  const apply = calls[0].options.onPayload;
  const original = Object.freeze({
    model: model.id,
    messages: ["p"],
    stream: true,
  });
  assert.deepEqual(apply(original, model), { ...original, temperature: 0.3 });
  assert.deepEqual(apply(original, { ...model, provider: "other" }), {
    ...original,
    temperature: 0.6,
  });
  assert.equal(apply(original, { ...model, id: "test-model-2" }), undefined);
  assert.equal(apply(original, { ...model, api: "unknown" }), undefined);
});

test("explicit captureModel bypasses per-model options", async () => {
  const { calls, registry } = recordingRegistry();
  const ctx = { modelRegistry: { ...registry, find: () => model } };
  const ref = "test/test-model";
  const binding = bindCompletion(
    ctx as never,
    [],
    ref,
    parseCaptureOptions({ [ref]: { temperature: 0 } }),
  )!;
  await binding.generateText("p", signal);
  assert.equal("onPayload" in calls[0].options, false);
});

test("each API accepts only its sampling fields", () => {
  const apply = capturePayload(
    parseCaptureOptions({
      "test/test-model": {
        top_p: 0.5,
        top_k: 20,
        reasoning_effort: "high",
        "generationConfig.thinkingConfig.thinkingBudget": 0,
        "generationConfig.httpOptions": { baseUrl: "other" },
        "generationConfig.thinkingConfig.__proto__": {},
      },
    }),
  );
  for (const api of ["openai-responses", "azure-openai-responses"]) {
    assert.deepEqual(apply({}, { ...model, api }), { top_p: 0.5 });
  }
  const direct = {
    ...model,
    baseUrl: "https://api.openai.com/v1",
    provider: "openai",
    api: "openai-responses",
  };
  const response = capturePayload(
    new Map([["openai/test-model", { temperature: 0.4 }]]),
  );
  assert.deepEqual(response({ input: [] }, direct), { input: [] });
  assert.equal(response({ max_output_tokens: 512 }, direct)?.temperature, 0.4);
  assert.deepEqual(apply({}, { ...model, api: "anthropic-messages" }), {
    top_p: 0.5,
    top_k: 20,
  });
  const payload = { config: { thinkingConfig: { thinkingLevel: "HIGH" } } };
  assert.deepEqual(apply(payload, { ...model, api: "google-vertex" }), payload);
});

test("Anthropic sampling respects thinking and model restrictions", () => {
  const apply = capturePayload(
    parseCaptureOptions({
      "test/test-model": { temperature: 0.4, top_k: 12 },
    }),
  );
  const claude = { ...model, api: "anthropic-messages" };
  for (const type of ["enabled", "adaptive"]) {
    const payload = { thinking: { type } };
    assert.deepEqual(apply(payload, claude) ?? payload, payload);
  }
  for (const compat of [
    { supportsTemperature: false },
    { supportsMidConvoEffort: true },
  ]) {
    const result = apply({}, { ...claude, compat });
    assert.equal(result?.temperature, undefined);
  }
});

test("knob absent: streamSimple options stay exactly signal + sessionId", async () => {
  const { calls, registry } = recordingRegistry();
  const binding = bindingFor(registry);
  const answer = await binding.generateText("p", signal);
  assert.equal(answer, "captured");
  assert.deepEqual(Object.keys(calls[0].options).sort(), [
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
    const answer = await capture.withBinding("sid-1", binding, () =>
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
