import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  buildSessionProjection,
  convertToLlm,
  createAgentSessionFromServices,
  createAgentSessionRuntime,
  createAgentSessionServices,
  initTheme,
  prepareBranchEntries,
  SessionManager,
  SettingsManager,
  type CustomEntry,
} from "@earendil-works/pi-coding-agent";
import { createPiMemory } from "../src/extension.ts";

test("status commands render locally and stay out of Pi's model history", async (t) => {
  const cwd = mkdtempSync(join(tmpdir(), "ocsi-pi-status-"));
  process.env.OPENCODE_MEMORY_DIR = join(cwd, "memory");
  delete process.env.PI_MEMORY_CONFIG;
  const sessionManager = SessionManager.inMemory(cwd);
  const runtime = await createAgentSessionRuntime(
    async ({ cwd, agentDir, sessionManager }) => {
      const services = await createAgentSessionServices({
        cwd,
        agentDir,
        settingsManager: SettingsManager.inMemory(),
        resourceLoaderOptions: {
          noExtensions: true,
          noSkills: true,
          noPromptTemplates: true,
          noThemes: true,
          noContextFiles: true,
          extensionFactories: [
            createPiMemory({ options: { autoCapture: false } }),
          ],
        },
      });
      const opened = await createAgentSessionFromServices({
        services,
        sessionManager,
      });
      return { ...opened, services, diagnostics: services.diagnostics };
    },
    { cwd, agentDir: join(cwd, "agent"), sessionManager },
  );
  t.after(async () => {
    await runtime.dispose();
    rmSync(cwd, { recursive: true, force: true });
  });
  const { session } = runtime;
  const stream = t.mock.fn(() => assert.fail("unexpected model request"));
  session.agent.streamFunction = stream;
  await session.bindExtensions({ mode: "print" });
  initTheme("dark");
  const entries: CustomEntry[] = [];
  session.subscribe((event) => {
    if (event.type === "entry_appended" && event.entry.type === "custom")
      entries.push(event.entry);
  });
  const initial = [...session.messages];
  await session.prompt("/memory");
  await session.prompt("/memory-report");
  assert.deepEqual(session.messages, initial);
  assert.equal(entries.length, 2);
  for (const entry of entries) {
    const renderer = session.extensionRunner.getEntryRenderer(entry.customType);
    assert.ok(renderer);
    const component = renderer(
      entry,
      { expanded: false, keyHint: () => "", keyText: () => "" },
      session.extensionRunner.createContext().ui.theme,
    );
    assert.ok(component);
    assert.match(component.render(120).join("\n"), /CONTEXT[\s\S]+STORE/);
  }

  await session.prompt("/repo-init");
  assert.equal(stream.mock.callCount(), 0);
  const repo = session.messages.at(-1);
  assert.ok(repo?.role === "custom" && repo.customType === "repo-init");
  sessionManager.appendCustomMessageEntry("memory", "other extension", true);
  sessionManager.appendMessage({ role: "user", content: "next", timestamp: 1 });

  // Resume and compaction share Pi's session projection. Branch summaries
  // build their own message list from the saved entries.
  const branch = JSON.parse(JSON.stringify(sessionManager.getBranch()));
  for (const messages of [
    buildSessionProjection(branch).messages,
    prepareBranchEntries(branch).messages,
  ]) {
    const context = convertToLlm(messages);
    assert.deepEqual(context.map((message) => message.content), [
      [{ type: "text", text: repo.content }],
      [{ type: "text", text: "other extension" }],
      "next",
    ]);
  }

  const tool = session.getToolDefinition("memory_status");
  assert.ok(tool);
  const result = await tool.execute(
    "explicit",
    {},
    undefined,
    undefined,
    session.extensionRunner.createToolContext("explicit", undefined),
  );
  assert.match(JSON.stringify(result.content), /STORE/);
});
