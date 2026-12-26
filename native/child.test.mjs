import assert from "node:assert/strict";
import test from "node:test";
import { run } from "./child.mjs";
import { guest } from "./guest.mjs";

function probe(t, source, allowance = 10_000) {
  return run("fixture shutdown", [process.execPath, "-e", source], guest(t), allowance);
}

test("a successful exit disarms the deadline", async t => {
  const { stdout } = await probe(t, 'console.log("PASS")');
  assert.equal(stdout.trim(), "PASS");
});

test("a delayed exit 143 is a genuine failure", async t => {
  await assert.rejects(probe(t, 'setTimeout(() => { console.error("failed"); process.exitCode = 143; }, 250)'), error => {
    assert.match(error.message, /fixture shutdown: .*exit 143/);
    assert.match(error.message, /failed/);
    assert.doesNotMatch(error.message, /watchdog/);
    return true;
  });
});

// Allow the tiny Node probe two seconds to start even on busy runners.
// It cannot exit naturally. A PASS marker must not defeat the watchdog.
for (const marker of ["", "PASS", "failure during teardown"]) {
  test("watchdog preserves diagnostics for a hung child: " + (marker || "silent"), async t => {
    const output = marker === "PASS" ? 'console.log("PASS");' :
      marker ? 'setTimeout(() => console.error("failure during teardown"), 250);' : "";
    const source = output + "setInterval(() => {}, 1000)";
    await assert.rejects(probe(t, source, 2_000), error => {
      assert.match(error.message, /watchdog exceeded 2000 ms allowance: fixture shutdown/);
      assert.match(error.message, /\d+ ms elapsed, exit .+, signal .+/);
      assert.ok(error.message.includes(marker), error.message);
      return true;
    });
  });
}

// Node on Windows closes the child's pipes on exit even with inherited
// handles. On POSIX a grandchild can keep them open after the direct exit.
if (process.platform !== "win32") {
  function inheritPipes(ms) {
    return `
      const { spawn } = require("node:child_process");
      spawn(process.execPath, ["-e", "setTimeout(() => {}, ${ms})"],
        { stdio: "inherit" }).unref();
      console.log("PASS");
    `;
  }

  test("a brief output delay does not trip the child deadline", async t => {
    const { stdout } = await probe(t, inheritPipes(2500), 2_000);
    assert.equal(stdout.trim(), "PASS");
  });

  test("a pipe left open after exit has its own deadline", async t => {
    await assert.rejects(probe(t, inheritPipes(8000), 2_000), error => {
      assert.match(error.message, /output pipe still open 5000 ms after exit/);
      assert.match(error.message, /fixture shutdown: .*exit 0, signal null/);
      assert.match(error.message, /PASS/);
      assert.doesNotMatch(error.message, /watchdog/);
      return true;
    });
  });
}
