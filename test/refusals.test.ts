// A provider refusal must reach the engine under its own reason, so capture
// stops asking a provider that will keep refusing. The provider's own text must
// never leave the adapter.
import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { streamSimple } from "@earendil-works/pi-ai/api/openai-completions";
import { bindCompletion } from "../src/completion.ts";
import { createPiMemory } from "../src/extension.ts";

const OPAQUE = "pT4kW9sZ2nX7cV5bM1jH8gF3dL6qR0yA";
const signal = new AbortController().signal;

/** The real pi-ai client against a local server that refuses every request. */
async function refusingProvider(t: TestContext, status: number, text: string) {
  let requests = 0;
  const server = createServer((req, res) => {
    requests++;
    req.resume();
    const error = JSON.stringify({ error: { message: `${text} ${OPAQUE}` } });
    // A 200 fails inside the stream, after the response was accepted.
    if (status === 200) {
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.end(`data: ${error}\n\n`);
      return;
    }
    res.writeHead(status, { "content-type": "application/json" });
    res.end(error);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));
  const model = {
    provider: "fixture",
    id: "scripted",
    name: "Scripted",
    api: "openai-completions",
    baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    input: ["text"],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    reasoning: false,
    contextWindow: 128000,
    maxTokens: 1024,
  };
  return {
    requests: () => requests,
    model,
    registry: {
      find: () => model,
      streamSimple: (m: never, context: never, options: any) =>
        streamSimple(m, context, { ...options, apiKey: "sk-test" }),
    },
  };
}

async function failure(model: unknown, modelRegistry: unknown): Promise<string> {
  const binding = bindCompletion({ model, modelRegistry } as never, [])!;
  const error = await binding.generateText("p", signal).then(
    () => undefined,
    (thrown: unknown) => thrown,
  );
  assert.ok(error instanceof Error);
  assert.equal(error.cause, undefined);
  return error.message;
}

test("a refusal is named by a fixed phrase and never by provider text", async (t) => {
  for (const [status, text, code] of [
    [401, "Incorrect API key", "provider_error: authentication failed"],
    [402, "Payment required", "provider_error: quota exhausted"],
    [429, "insufficient_quota", "provider_error: quota exhausted"],
    [429, "Free usage limit reached", "provider_error: quota exhausted"],
    [429, "Weekly usage limit reached", "provider_error: quota exhausted"],
    [429, "Rate limit reached", "provider_error: rate limited"],
    // These say "quota" but reset within a minute: Gemini, Azure, DashScope.
    [429, "You exceeded your current quota", "provider_error: rate limited"],
    [429, "See aka.ms/oai/quotaincrease", "provider_error: rate limited"],
    [429, "insufficient_quota #token-limit", "provider_error: rate limited"],
    // The same model can recover from these, so they must not stop capture.
    [401, "Token expired", "provider_error"],
    [402, "Credits held by in-flight requests", "provider_error"],
    [402, "Credits held by requests in flight", "provider_error"],
    [403, "Your input was flagged by moderation", "provider_error"],
    [400, "Invalid quota field", "provider_error"],
    [404, "Not found", "provider_error"],
    [500, "authentication backend unavailable", "provider_error"],
    [200, "upstream error 401 Unauthorized", "provider_error"],
    [200, "upstream error 402 Payment Required", "provider_error"],
  ] as const) {
    const provider = await refusingProvider(t, status, text);
    assert.equal(
      await failure(provider.model, provider.registry),
      `Capture completion failed (${code})`,
      `${status} ${text}`,
    );
    assert.equal(provider.requests(), 1);
  }
});

test("a failure without a provider refusal stays generic", async () => {
  const model = { provider: "fixture", id: "scripted" };
  const failing = (statuses: number[], routed = model) => ({
    streamSimple: (_model: unknown, _context: unknown, options: any) => ({
      async result() {
        for (const status of statuses)
          options.onResponse({ status, headers: {} }, routed);
        return {
          stopReason: "error",
          errorMessage: `API key authentication failed, quota ${OPAQUE}`,
          content: [],
        };
      },
    }),
  });
  const generic = "Capture completion failed (provider_error)";
  assert.equal(await failure(model, failing([])), generic, "missing key");
  assert.equal(await failure(model, failing([401, 503])), generic, "last attempt");
  const backend = { provider: "backend", id: "routed" };
  assert.equal(await failure(model, failing([401], backend)), generic, "virtual model");
});

/** Runs two settled turns and returns what the engine asked for and recorded. */
async function capture(t: TestContext, status: number, text = "refused") {
  const provider = await refusingProvider(t, status, text);
  const root = mkdtempSync(join(tmpdir(), "ocsi-pi-refusal-"));
  const previous = process.env.OPENCODE_MEMORY_DIR;
  const previousConfig = process.env.PI_MEMORY_CONFIG;
  process.env.OPENCODE_MEMORY_DIR = join(root, "memory");
  delete process.env.PI_MEMORY_CONFIG;
  const warnings = t.mock.method(console, "warn", () => {});
  let now = Date.now();
  t.mock.method(Date, "now", () => now);
  const handlers = new Map<string, (event: unknown, ctx: unknown) => unknown>();
  const entries: Record<string, unknown>[] = [];
  const ctx = {
    cwd: root,
    model: provider.model,
    modelRegistry: provider.registry,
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
    options: { captureSeatLimit: 0 },
    // With this hook, agent_settled waits for the capture to finish.
    capture: (current) =>
      bindCompletion(
        current,
        entries.map((entry) => entry.message),
      ),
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
  const evidence = () => {
    const dir = join(root, "memory", "evidence");
    if (!existsSync(dir)) return "";
    return readdirSync(dir)
      .map((file) => readFileSync(join(dir, file), "utf8"))
      .join("\n");
  };
  await fire("session_start");
  for (const turn of [1, 2]) {
    entries.push(
      {
        type: "message",
        message: {
          role: "user",
          content: `Remember this project fact ${turn}: the nightly archive job keeps fourteen days of tarballs, and that retention window is a deliberate operational constraint for every future maintenance session.`,
        },
      },
      {
        type: "message",
        message: {
          role: "assistant",
          stopReason: "stop",
          content: [{ type: "text", text: "Noted." }],
        },
      },
    );
    await fire("agent_settled");
    // Move past the capture cooldown.
    now += 10 * 60_000;
  }
  assert.doesNotMatch(
    evidence() + JSON.stringify(warnings.mock.calls.map((c) => c.arguments)),
    new RegExp(OPAQUE),
  );
  const reasons = [
    ...evidence().matchAll(/^ev=auto_capture_finish .* reason=(\S+)/gm),
  ].map((match) => match[1]);
  return { requests: provider.requests(), reasons };
}

test("only a lasting refusal stops capture on later turns", async (t) => {
  await t.test("401", async (t) => {
    assert.deepEqual(await capture(t, 401), {
      requests: 1,
      reasons: ["auth_failed"],
    });
  });
  await t.test("403", async (t) => {
    assert.deepEqual(await capture(t, 403), {
      requests: 2,
      reasons: ["capture_threw", "capture_threw"],
    });
  });
  await t.test("429 with exhausted quota", async (t) => {
    assert.deepEqual(await capture(t, 429, "insufficient_quota"), {
      requests: 1,
      reasons: ["quota_exhausted"],
    });
  });
  await t.test("429 after rate-limit backoff", async (t) => {
    assert.deepEqual(await capture(t, 429, "rate limit reached"), {
      requests: 2,
      reasons: ["rate_limited", "rate_limited"],
    });
  });
});
