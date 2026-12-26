import { join } from "node:path";
import { pathToFileURL } from "node:url";

const [adapter, root, agentDir, baseUrl, prompt] = process.argv.slice(2);
const cwd = process.cwd();
const extensionPath = join(root, "src/extension.ts");

// Resolve the peer's SDK from its own locked installation, keeping the Pi
// adapter independent of Oh My Pi's packages.
async function openPeer() {
  const load = (name: string) => import(pathToFileURL(Bun.resolveSync(name, root)).href);
  const { buildModel } = await load("@oh-my-pi/pi-catalog/build");
  const { createAgentSession, SessionManager, Settings } = await load("@oh-my-pi/pi-coding-agent");
  const { initializeExtensions } = await load("@oh-my-pi/pi-coding-agent/modes/runtime-init");
  const { session, extensionsResult } = await createAgentSession({
    cwd, agentDir,
    sessionManager: SessionManager.inMemory(cwd),
    settings: Settings.isolated({ "models.offline": true, "compaction.autoContinue": false }),
    model: buildModel({
      id: "scripted", name: "Scripted", provider: "openai",
      api: "openai-completions", baseUrl, reasoning: false, input: ["text"],
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      contextWindow: 128000, maxTokens: 4096,
    }),
    getApiKey: async () => "fake-key",
    additionalExtensionPaths: [extensionPath],
    disableExtensionDiscovery: true, disableModelFallback: true,
    enableMCP: false, enableLsp: false, enableIrc: false, skipPythonPreflight: true,
    noContextFiles: true, contextFiles: [], skills: [], rules: [], promptTemplates: [],
    cacheWarming: "off",
    systemPrompt: "You are an AI agent. Use the requested tools.",
  });
  const report = (...args: unknown[]) => console.error("extension runtime error", ...args);
  try {
    if (extensionsResult.errors.length) throw new Error(JSON.stringify(extensionsResult.errors));
    await initializeExtensions(session, {
      mode: "rpc", reportSendError: report, reportRuntimeError: report,
    });
    return { session, runtime: session };
  } catch (error) {
    await session.dispose();
    throw error;
  }
}

const { session, runtime } = adapter === "pi"
  ? await (await import("./session.ts")).openSession(cwd, agentDir, baseUrl, { extensionPath })
  : await openPeer();
try {
  await session.prompt(prompt);
  await Bun.write(join(agentDir, "messages.json"), JSON.stringify(session.messages));
} finally {
  await runtime.dispose();
}
