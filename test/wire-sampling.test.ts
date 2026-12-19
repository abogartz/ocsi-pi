// Wire proof: per-call capture sampling must reach the HTTP request body and
// beat the model's own samplingParams (the failure mode opencode hit, where
// the session model's config won over per-call options). Runs the real
// pi-ai openai-completions streamSimple against a local SSE server.
import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { streamSimple } from "@earendil-works/pi-ai/api/openai-completions";
import { streamSimple as googleStream } from "@earendil-works/pi-ai/api/google-generative-ai";
import { bindCompletion } from "../src/completion.ts";

const signal = new AbortController().signal;

function sseBody() {
  return [
    'data: {"id":"c1","object":"chat.completion.chunk","created":1,"model":"test-model","choices":[{"index":0,"delta":{"role":"assistant","content":"captured"},"finish_reason":"stop"}]}',
    "",
    "data: [DONE]",
    "",
  ].join("\n");
}

async function startRecorder(response = sseBody()) {
  const bodies: Array<Record<string, any>> = [];
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => {
      bodies.push(JSON.parse(Buffer.concat(chunks).toString()));
      res.writeHead(200, {
        "content-type": "text/event-stream",
        "cache-control": "no-cache",
      });
      res.end(response);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as AddressInfo).port;
  return {
    bodies,
    baseUrl: `http://127.0.0.1:${port}`,
    close: () =>
      new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

function testModel(baseUrl: string, extra: Record<string, unknown> = {}) {
  return {
    id: "test-model",
    name: "Test Model",
    api: "openai-completions",
    provider: "test",
    baseUrl,
    input: ["text"],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    reasoning: false,
    contextWindow: 128000,
    maxTokens: 1024,
    ...extra,
  };
}

// The real registry resolves auth at request time and injects the key; the
// fake does the same so pi-ai sees a credentialed request.
function delegatingRegistry(
  stream: typeof streamSimple | typeof googleStream = streamSimple,
) {
  return {
    streamSimple: (model: never, context: never, options: any) =>
      stream(model, context, { ...options, apiKey: "sk-test" }),
  };
}

test("model samplingParams reach the wire when no knob is set", async (t) => {
  const recorder = await startRecorder();
  t.after(recorder.close);
  const binding = bindCompletion(
    {
      model: testModel(recorder.baseUrl, {
        samplingParams: { temperature: 0.9 },
      }),
      modelRegistry: delegatingRegistry(),
    } as never,
    [{ role: "user", content: "hi" }],
  )!;
  const answer = await binding.generateText("p", signal);
  assert.equal(answer, "captured");
  assert.equal(recorder.bodies.length, 1);
  assert.equal(recorder.bodies[0].temperature, 0.9);
});

test("per-call temp beats the model samplingParams on the wire", async (t) => {
  const recorder = await startRecorder();
  t.after(recorder.close);
  const binding = bindCompletion(
    {
      model: testModel(recorder.baseUrl, {
        samplingParams: { temperature: 0.9 },
      }),
      modelRegistry: delegatingRegistry(),
    } as never,
    [{ role: "user", content: "hi" }],
  )!;
  const answer = await binding.generateText("p", signal, { temp: 0 });
  assert.equal(answer, "captured");
  assert.equal(recorder.bodies.length, 1);
  assert.equal(recorder.bodies[0].temperature, 0);
});

test("expressible thinking reaches the wire as reasoning_effort", async (t) => {
  const recorder = await startRecorder();
  t.after(recorder.close);
  const binding = bindCompletion(
    {
      model: testModel(recorder.baseUrl, {
        reasoning: true,
        compat: { supportsReasoningEffort: true },
      }),
      modelRegistry: delegatingRegistry(),
    } as never,
    [{ role: "user", content: "hi" }],
  )!;
  await binding.generateText("p", signal, { thinking: "low" });
  assert.equal(recorder.bodies[0].reasoning_effort, "low");
});

test("thinking off sends no reasoning_effort even on an effort-capable model", async (t) => {
  const recorder = await startRecorder();
  t.after(recorder.close);
  const binding = bindCompletion(
    {
      model: testModel(recorder.baseUrl, {
        reasoning: true,
        compat: { supportsReasoningEffort: true },
      }),
      modelRegistry: delegatingRegistry(),
    } as never,
    [{ role: "user", content: "hi" }],
  )!;
  await binding.generateText("p", signal, { thinking: "off" });
  assert.equal(recorder.bodies[0].reasoning_effort, undefined);
});

test("capture settings beat model defaults, then the lock wins without changing other calls", async (t) => {
  const recorder = await startRecorder();
  t.after(recorder.close);
  const model = testModel(recorder.baseUrl, {
    id: "vendor/model",
    samplingParams: { temperature: 0.9, top_p: 0.95 },
  });
  const ctx = { model, modelRegistry: delegatingRegistry() };
  const entries = new Map([
    [
      "test/vendor/model",
      { temperature: 0.4, top_p: 0.7, reasoning_effort: "high" },
    ],
  ]);
  const binding = bindCompletion(ctx as never, [], undefined, entries)!;
  await binding.generateText("first", signal);
  await binding.generateText("second", signal, { temp: 0, thinking: "off" });
  await bindCompletion(ctx as never, [])!.generateText("control", signal);
  assert.deepEqual(
    recorder.bodies.map((b) => [b.temperature, b.top_p, b.reasoning_effort]),
    [
      [0.4, 0.7, "high"],
      [0, 0.7, undefined],
      [0.9, 0.95, undefined],
    ],
  );
});

test("a global effort lock beats model and per-level defaults on each call", async (t) => {
  const recorder = await startRecorder();
  t.after(recorder.close);
  const entries = new Map([
    ["test/test-model", { reasoning_effort: "medium" }],
  ]);
  for (const defaults of [
    { samplingParams: { reasoning_effort: "high" } },
    { samplingParamsByThinkingLevel: { off: { reasoning_effort: "high" } } },
  ]) {
    const model = testModel(recorder.baseUrl, {
      reasoning: true,
      compat: { supportsReasoningEffort: true },
      ...defaults,
    });
    const ctx = { model, modelRegistry: delegatingRegistry() };
    const binding = bindCompletion(ctx as never, [], undefined, entries)!;
    await binding.generateText("off", signal, { thinking: "off" });
    await binding.generateText("low", signal, { thinking: "low" });
    await binding.generateText("unlocked", signal);
  }
  assert.deepEqual(
    recorder.bodies.map((b) => b.reasoning_effort),
    [undefined, "low", "medium", undefined, "low", "medium"],
  );
});

test("flat reasoning_effort cannot contradict Pi's provider-specific thinking settings", async (t) => {
  const recorder = await startRecorder();
  t.after(recorder.close);
  const entries = new Map([["test/test-model", { reasoning_effort: "low" }]]);
  for (const thinkingFormat of ["openrouter", "deepseek"]) {
    const model = testModel(recorder.baseUrl, {
      reasoning: true,
      compat: { thinkingFormat },
    });
    const ctx = { model, modelRegistry: delegatingRegistry() };
    const binding = bindCompletion(ctx as never, [], undefined, entries)!;
    await binding.generateText("p", signal);
  }
  assert.deepEqual(recorder.bodies[0].reasoning, { effort: "none" });
  assert.deepEqual(recorder.bodies[1].thinking, { type: "disabled" });
  for (const body of recorder.bodies)
    assert.equal(body.reasoning_effort, undefined);
});

test("Gemini capture changes the thinking budget and preserves sibling fields on the wire", async (t) => {
  const recorder = await startRecorder(
    'data: {"candidates":[{"content":{"role":"model","parts":[{"text":"captured"}]},"finishReason":"STOP"}]}\n\n',
  );
  t.after(recorder.close);
  const model = testModel(recorder.baseUrl, {
    api: "google-generative-ai",
    provider: "google",
    id: "gemini-2.5-flash",
    reasoning: true,
  });
  const ctx = { model, modelRegistry: delegatingRegistry(googleStream) };
  const entries = new Map([
    [
      "google/gemini-2.5-flash",
      {
        "generationConfig.thinkingConfig.thinkingBudget": 0,
        "generationConfig.temperature": 0.7,
        "generationConfig.topP": 0.8,
      },
    ],
  ]);
  const options = { temp: 0, thinking: "low" };
  await bindCompletion(ctx as never, [])!.generateText(
    "control",
    signal,
    options,
  );
  const binding = bindCompletion(ctx as never, [], undefined, entries)!;
  assert.equal(await binding.generateText("p", signal, options), "captured");
  const [control, capture] = recorder.bodies.map((b) => b.generationConfig);
  assert.ok(control.thinkingConfig.thinkingBudget > 0);
  assert.equal(capture.thinkingConfig.thinkingBudget, 0);
  assert.equal(capture.thinkingConfig.includeThoughts, true);
  assert.equal(capture.temperature, 0);
  assert.equal(capture.topP, 0.8);
});
