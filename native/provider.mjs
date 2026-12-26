import { createServer } from "node:http";
import { once } from "node:events";
import { writeFileSync } from "node:fs";
import { join } from "node:path";

export const memoryTools = [
  "memory_consolidate", "memory_decay", "memory_evidence", "memory_export",
  "memory_forget", "memory_import", "memory_init", "memory_list",
  "memory_merge_review", "memory_recall", "memory_remember", "memory_status",
  "memory_undo", "memory_update",
];

export function configureCli(home, baseUrl) {
  const fixture = {
    api: "openai-completions", baseUrl, apiKey: "fake-key",
    models: [{ id: "scripted", name: "Scripted", reasoning: false,
      input: ["text"], contextWindow: 128000, maxTokens: 4096,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } }],
  };
  writeFileSync(join(home.agent, "models.json"), JSON.stringify({ providers: { fixture } }));
  writeFileSync(join(home.memory, "pi.json"), JSON.stringify({ autoCapture: false }));
}

// Minimal OpenAI-compatible fixture for the pinned host. Exercise real
// tool serialization without sending a prompt to a paid provider.
export async function provider(t, respond) {
  const model = await startProvider(respond);
  t.after(model.close);
  return model.baseUrl;
}

export async function startProvider(respond) {
  const server = createServer(async (req, res) => {
    let body = "";
    try {
      for await (const chunk of req) body += chunk;
    } catch (error) {
      // A failing child may disconnect halfway through its request.
      // Let the supervisor report its status and captured diagnostics.
      if (!req.complete && error.code === "ECONNRESET") return;
      res.destroy(error);
      return;
    }
    const request = JSON.parse(body);
    const { usage, ...reply } = respond(request);
    const finish_reason = reply.tool_calls ? "tool_calls" : "stop";
    const meta = { id: "chatcmpl-fixture", model: "scripted", created: 1 };
    if (!request.stream) {
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ ...meta, object: "chat.completion", usage,
        choices: [{ index: 0, message: { role: "assistant", ...reply }, finish_reason }] }));
      return;
    }
    res.setHeader("content-type", "text/event-stream");
    function send(delta, reason = null, cumulative) {
      const choices = [{ index: 0, delta, finish_reason: reason }];
      res.write("data: " + JSON.stringify({ ...meta, object: "chat.completion.chunk", choices, usage: cumulative }) + "\n\n");
    }
    // The text delta and final frame report the same cumulative usage.
    send({ role: "assistant", ...reply }, null, usage);
    send({}, finish_reason);
    if (usage) {
      res.write("data: " + JSON.stringify({ ...meta, object: "chat.completion.chunk", choices: [], usage }) + "\n\n");
    }
    res.end("data: [DONE]\n\n");
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return {
    baseUrl: "http://127.0.0.1:" + server.address().port + "/v1",
    close() { server.close(); server.closeAllConnections(); },
  };
}
