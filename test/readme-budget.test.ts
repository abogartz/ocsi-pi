import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

// Lower this limit when the README shrinks. Move detail into DEVELOPMENT.md
// and link to it instead of raising the limit.
const MAX_LINES = 59;
const readme = readFileSync(new URL("../README.md", import.meta.url), "utf8");

test("README fits the introductory page budget", () => {
  const lines = readme.replace(/\r?\n$/, "").split("\n").length;
  assert.ok(
    lines <= MAX_LINES,
    `README.md has ${lines} lines (limit ${MAX_LINES}). Move details to DEVELOPMENT.md.`,
  );
});

test("README leads with the registry install command", () => {
  const lines = readme.split(/\r?\n/);
  const start = lines.findIndex((line) => line.startsWith("```"));
  assert.ok(start >= 0 && start < 9, "Show the install command in the first ten lines");
  const intro = lines.slice(0, start).join("\n");
  assert.ok(intro.includes("Pi 1.7.0"), "Name the tested host version before installation");
  assert.ok(intro.includes("Node.js 22.19.0"), "State the runtime requirement before installation");
  assert.equal(
    lines.filter((line) => /^pi\s+install\s+/.test(line.trim())).length,
    1,
    "Keep alternate installation instructions in DEVELOPMENT.md",
  );
  assert.deepEqual(lines.slice(start, start + 3), [
    "```sh",
    "pi install npm:ocsi-pi",
    "```",
  ]);
});
