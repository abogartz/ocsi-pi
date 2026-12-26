import { spawn, spawnSync } from "node:child_process";

// Report the timer's observation independently of the exit status. In
// particular, a genuine exit 143 is not evidence that we killed the child.
export function run(phase, [bin, ...args], { cwd, env }, allowance) {
  return new Promise((resolve, reject) => {
    const started = performance.now();
    const windows = process.platform === "win32";
    const child = spawn(bin, args, {
      cwd, env, windowsHide: true, detached: !windows,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let expired = false;
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8").on("data", chunk => { stdout += chunk; });
    child.stderr.setEncoding("utf8").on("data", chunk => { stderr += chunk; });
    const timer = setTimeout(() => {
      expired = true;
      // A registry install may have spawned a package manager.
      if (windows) {
        spawnSync("taskkill", ["/pid", String(child.pid), "/t", "/f"], {
          windowsHide: true, timeout: 5000,
        });
        child.kill("SIGKILL");
      } else {
        try { process.kill(-child.pid, "SIGKILL"); }
        catch (error) { if (error.code !== "ESRCH") child.kill("SIGKILL"); }
      }
    }, allowance);
    child.once("error", error => {
      clearTimeout(timer);
      reject(new Error(phase + ": " + error.message, { cause: error }));
    });
    // A descendant can inherit the pipes. Give buffered output a separate
    // five seconds to drain without misclassifying an already exited child.
    let drainTimer;
    child.once("exit", (code, signal) => {
      clearTimeout(timer);
      drainTimer = setTimeout(() => {
        child.off("close", finish);
        child.stdout.destroy();
        child.stderr.destroy();
        finish(code, signal, "output pipe still open 5000 ms after exit: ");
      }, 5_000);
    });
    child.once("close", finish);
    function finish(code, signal, drainFailure = "") {
      clearTimeout(timer);
      clearTimeout(drainTimer);
      const elapsed = Math.round(performance.now() - started);
      const status = phase + ": " + elapsed + " ms elapsed, exit " + code + ", signal " + signal;
      if (expired || code !== 0 || drainFailure) {
        const why = expired ? "watchdog exceeded " + allowance + " ms allowance: " : "";
        reject(new Error(why + drainFailure + status + "\n" + stdout + "\n" + stderr));
      } else {
        console.log(status);
        resolve({ stdout, stderr });
      }
    }
  });
}
