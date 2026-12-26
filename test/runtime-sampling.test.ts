import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

for (const trigger of ["agent_settled", "session_compact"]) {
  test(`${trigger} uses pi.json and the model bound at capture time`, (t) => {
    const root = mkdtempSync(join(tmpdir(), "ocsi-pi-sampling-"));
    const env = {
      OPENCODE_MEMORY_DIR: root,
      OPENCODE_COMMANDS_DIR: join(root, "commands"),
      PI_MEMORY_CONFIG: join(root, "pi.json"),
    };
    // The engine caches SQLite handles. Let the child exit before removing the store on Windows.
    t.after(() => rmSync(root, { recursive: true, force: true }));
    writeFileSync(
      env.PI_MEMORY_CONFIG,
      JSON.stringify({
        captureOptions: {
          "test/vendor/model": { top_p: 0.7, temperature: 0.6 },
        },
        generateOverrides: { options: { temperature: 0 } },
        captureEveryNTurns: 0,
      }),
    );
    execFileSync(
      process.execPath,
      ["--import", "tsx", "test/fixtures/runtime-sampling.ts", trigger],
      {
        env: { ...process.env, ...env },
        timeout: 30000,
      },
    );
  });
}
