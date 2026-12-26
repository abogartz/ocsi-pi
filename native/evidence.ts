import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parseLine } from "../node_modules/opencode-self-improvement/src/core/logfmt/format.ts";

// Each child owns a fresh store. Read every day in case a turn crosses UTC midnight.
export function readEvidenceLog() {
  const dir = join(process.env.OPENCODE_MEMORY_DIR!, "evidence");
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter(file => file.endsWith(".logfmt")).sort()
    .flatMap(file => readFileSync(join(dir, file), "utf8").split("\n"))
    .map(line => parseLine(line)).filter(row => row !== null);
}

// capture_lag precedes cursor advancement and seat release. The outer child
// watchdog bounds this wait even when a fixture advances the wall clock.
export async function waitForCapture(count: number) {
  for (;;) {
    const events = readEvidenceLog();
    const finished = events.filter(row => row.ev === "auto_capture_finish");
    if (finished.length >= count) {
      assert.equal(finished.length, count);
      assert.equal(finished.at(-1)?.reason, "completed");
      assert.equal(events.filter(row => row.ev === "capture_lag").length, count);
      return;
    }
    await Bun.sleep(10);
  }
}
