import { mkdtempSync, mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

// Keep the CLI away from the checkout and the user's real providers and store.
export function guest(t) {
  const root = mkdtempSync(join(tmpdir(), "ocsi-pi-"));
  t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 5 }));
  const cwd = join(root, "project");
  const agent = join(root, "agent");
  const memory = join(root, "memory");
  for (const dir of [cwd, agent, memory]) mkdirSync(dir, { mode: 0o700 });
  const env = {
    PATH: process.env.PATH, HOME: root, USERPROFILE: root,
    APPDATA: join(root, "roaming"), LOCALAPPDATA: join(root, "local"),
    TMPDIR: root, TEMP: root, TMP: root,
    XDG_CONFIG_HOME: join(root, "config"), XDG_DATA_HOME: join(root, "data"),
    XDG_CACHE_HOME: join(root, "cache"), XDG_STATE_HOME: join(root, "state"),
    PI_CODING_AGENT_DIR: agent, PI_CONFIG_DIR: ".pi",
    OPENCODE_MEMORY_DIR: memory, OPENCODE_MEMORY_SYMPTOM: "off",
    OPENAI_API_KEY: "fake-key", PI_SKIP_VERSION_CHECK: "1",
  };
  for (const key of ["SystemRoot", "ComSpec", "PATHEXT", "WINDIR"]) {
    if (process.env[key]) env[key] = process.env[key];
  }
  return { cwd, env, agent, memory };
}
