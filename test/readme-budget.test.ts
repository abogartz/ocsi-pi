import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

// This budget includes the capture interval instructions. Lower it when
// trimming the combined page. Move longer examples to DEVELOPMENT.md.
const MAX_LINES = 59;
const readme = readFileSync(new URL("../README.md", import.meta.url), "utf8");
const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));

// The host peer sets the minimum even when development uses a newer SDK.
// Support the exact pins, ^x.y.z and >=x.y.z ranges used by the adapters.
function floor(requirement: string): string {
  const match = /^(?:\^|>=)?(\d+\.\d+\.\d+)(?:\s|$)/.exec(requirement);
  assert.ok(match, `Cannot determine the version floor from ${requirement}`);
  return match[1];
}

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
  const host = "@earendil-works/pi-coding-agent";
  assert.equal(intro.match(/\bPi (\d\S*)/)?.[1], floor(pkg.peerDependencies[host]),
    "Name the minimum host version before installation");
  assert.equal(intro.match(/\bNode\.js (\d\S*)/)?.[1], floor(pkg.engines.node),
    "State the runtime requirement before installation");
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

test("the engine updater can find the live pin in DEVELOPMENT.md", () => {
  // scripts/fanout-receiver.mjs runs git grep for this literal before updating the lockfile.
  const pin = pkg.dependencies["opencode-self-improvement"];
  assert.doesNotMatch(readme, /opencode-self-improvement@\d/, "Link to the engine pin instead of copying it");
  const notes = readFileSync(new URL("../DEVELOPMENT.md", import.meta.url), "utf8");
  assert.ok(
    notes.includes(`\`opencode-self-improvement@${pin}\``),
    "Keep the current engine pin in the Pins section and use plain versions in dated records.",
  );
});
