import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import {
  createBashTool,
  createPowerShellTool,
  type ExtensionFactory,
} from "@earendil-works/pi-coding-agent";
import { createPiMemory } from "../src/extension.ts";
import { parseLine } from "../node_modules/opencode-self-improvement/src/core/logfmt/format.ts";
import { resolveRepo } from "../node_modules/opencode-self-improvement/src/identity/repokey.ts";
import { PULL_HEADER } from "../node_modules/opencode-self-improvement/src/inject/pull.ts";
import { appendMemory } from "../node_modules/opencode-self-improvement/src/store/files/append.ts";
import { openSession } from "./session.ts";

const [cwd, agentDir, baseUrl, shell] = process.argv.slice(2);
await appendMemory({
  type: "learning",
  scope: "azurite",
  content: "When azurite deployment reports a stale manifest, rebuild the project manifest using the cobalt queue before retrying the release.",
  repo: resolveRepo(cwd).key,
});
const observed: Array<{ isError: boolean; exit: unknown; pulled: boolean }> = [];
const fixture: ExtensionFactory = async pi => {
  await createPiMemory({ options: { autoCapture: false, pullTools: [shell] } })(pi);
  // Only replace process execution. Pi supplies the error flag and structured exit.
  const create = shell === "powershell" ? createPowerShellTool : createBashTool;
  const exits = [1, 0];
  pi.registerTool(create(cwd, {
    operations: {
      async exec(_command, _cwd, options) {
        const exitCode = exits.shift()!;
        // Text alone would reverse both outcomes if the exit codes were lost.
        const summary = exitCode === 0 ? "0 failed" : "run complete";
        options.onData(Buffer.from(`azurite deployment stale manifest cobalt queue: ${summary}`));
        return { exitCode };
      },
    },
  }));
  pi.on("tool_result", async event => {
    if (event.toolName !== shell) return;
    const result = event.structuredContent;
    observed.push({
      isError: event.isError,
      exit: result && typeof result === "object" && "exit_code" in result
        ? result.exit_code : undefined,
      pulled: event.content.some(part => part.type === "text" && part.text.includes(PULL_HEADER)),
    });
  });
};

const { session, runtime } = await openSession(cwd, agentDir, baseUrl, { extensions: [fixture] });
try {
  await session.prompt("Run the scripted failing test, then the passing test.");
  assert.ok(JSON.stringify(session.messages.at(-1)).includes("Recovered."));
  assert.deepEqual(observed, [
    { isError: true, exit: 1, pulled: false },
    { isError: false, exit: 0, pulled: true },
  ]);
  const dir = join(process.env.OPENCODE_MEMORY_DIR!, "evidence");
  const evidence = readdirSync(dir).sort().flatMap(file =>
    readFileSync(join(dir, file), "utf8").split("\n").map(parseLine),
  );
  assert.deepEqual(
    evidence.filter(row => row?.ev === "gate_check").map(row => row?.status),
    ["FAIL", "PASS"],
  );
  assert.deepEqual(
    evidence.filter(row => row?.ev === "t4_learning").map(row =>
      [row?.from, row?.to, row?.evidence_chain]),
    [["FAIL", "PASS", "[gate-fail,gate-retry]"]],
  );
  console.log("GATES-PASS " + shell);
} finally {
  await runtime.dispose();
}
