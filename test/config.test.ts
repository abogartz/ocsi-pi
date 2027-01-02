import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { memoryOptions } from "../src/config.ts";
import { createPiMemory } from "../src/extension.ts";

function configFile(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), "ocsi-pi-config-"));
  const file = join(dir, "pi.json");
  const previous = process.env.PI_MEMORY_CONFIG;
  process.env.PI_MEMORY_CONFIG = file;
  t.after(() => {
    if (previous === undefined) delete process.env.PI_MEMORY_CONFIG;
    else process.env.PI_MEMORY_CONFIG = previous;
    rmSync(dir, { recursive: true, force: true });
  });
  return (options: Record<string, unknown>) =>
    writeFileSync(file, JSON.stringify(options));
}

const pi = { name: "pi", configEnv: "PI_MEMORY_CONFIG" };

test("invalid captureEveryNTurns rejects Pi startup before registration", async (t) => {
  const write = configFile(t);
  const register = t.mock.fn();
  const api = {
    on: register,
    registerTool: register,
    registerCommand: register,
    sendMessage: register,
  };
  const error = {
    message: "pi memory option captureEveryNTurns must be a non-negative integer (0 is the off switch)",
  };
  for (const value of [
    true, false, null, -1, 1.5, Number.MAX_SAFE_INTEGER + 1,
    "", "  ", "never", "-1", "1.5", "Infinity", [], [1], {},
  ]) {
    write({ captureEveryNTurns: value });
    await assert.rejects(createPiMemory()(api), error, JSON.stringify(value));
  }
  assert.equal(register.mock.callCount(), 0);
});

test("Pi preserves omitted, disabled and positive capture intervals", (t) => {
  const write = configFile(t);
  write({});
  assert.deepEqual(memoryOptions({}, pi), {});
  for (const value of [0, "0", 1, "2", Number.MAX_SAFE_INTEGER]) {
    write({ captureEveryNTurns: value });
    assert.equal(memoryOptions({}, pi).captureEveryNTurns, value);
  }
});

test("Pi validates the effective interval after applying overrides", (t) => {
  const write = configFile(t);
  write({ captureEveryNTurns: true });
  const options = memoryOptions({ captureEveryNTurns: 0 }, pi);
  assert.equal(options.captureEveryNTurns, 0);
  write({ captureEveryNTurns: 5 });
  assert.throws(
    () => memoryOptions({ captureEveryNTurns: false }, pi),
    /captureEveryNTurns/,
  );
});
