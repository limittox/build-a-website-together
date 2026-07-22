import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import test from "node:test";

import {
  createClientCanaryPlugin,
  isProcessRunning,
  scanBuildDirectory,
  spawnManagedProcess,
  terminateProcessTree,
} from "./smoke-helpers.mjs";

async function waitFor(description, operation, timeoutMs = 5_000) {
  const deadline = Date.now() + timeoutMs;
  let lastError;
  while (Date.now() < deadline) {
    try {
      const result = await operation();
      if (result) return result;
    } catch (error) {
      lastError = error;
    }
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error(`Timed out waiting for ${description}.`, { cause: lastError });
}

test("scanBuildDirectory scans nested files without exposing matched secrets", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "smoke-scan-"));
  const secret = "unit-test-secret-that-must-stay-redacted";
  try {
    await mkdir(path.join(directory, "assets"));
    await writeFile(path.join(directory, "index.html"), "safe", "utf8");
    await writeFile(path.join(directory, "assets", "app.js"), `prefix:${secret}:suffix`, "utf8");

    await assert.rejects(
      scanBuildDirectory(directory, [{ label: "test secret", value: secret }]),
      (error) => {
        assert.match(error.message, /test secret/);
        assert.doesNotMatch(error.message, new RegExp(secret));
        return true;
      },
    );
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("scanBuildDirectory rejects symlinks instead of following or skipping them", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "smoke-symlink-"));
  const outside = await mkdtemp(path.join(os.tmpdir(), "smoke-symlink-target-"));
  try {
    await writeFile(path.join(directory, "index.html"), "safe", "utf8");
    await writeFile(path.join(outside, "outside.txt"), "safe", "utf8");
    await symlink(outside, path.join(directory, "linked-assets"), "junction");

    await assert.rejects(
      scanBuildDirectory(directory, []),
      /symbolic link/i,
    );
  } finally {
    await rm(directory, { recursive: true, force: true });
    await rm(outside, { recursive: true, force: true });
  }
});

test("client canary plugin reads the dedicated value only when Vite transforms HTML", () => {
  const environmentName = "VITE_UNIT_TEST_CLIENT_CANARY";
  const value = "unit-test-client-canary-value";
  const previous = process.env[environmentName];
  process.env[environmentName] = value;
  try {
    const plugin = createClientCanaryPlugin(environmentName);
    const marker = plugin.transformIndexHtml()[0];
    assert.equal(marker.tag, "meta");
    assert.deepEqual(marker.attrs, { name: environmentName, content: value });
    assert.equal(marker.injectTo, "head");
  } finally {
    if (previous === undefined) delete process.env[environmentName];
    else process.env[environmentName] = previous;
  }
});

test("terminateProcessTree safely accepts an absent child or PID", async () => {
  await terminateProcessTree(undefined, { forceMs: 50 });
  await terminateProcessTree({ pid: undefined, exitCode: null, signalCode: null }, { forceMs: 50 });
});

test("terminateProcessTree does not silently trust an exited Windows leader", async () => {
  const exitedChild = {
    pid: 2_147_480_001,
    exitCode: 1,
    signalCode: null,
  };
  if (process.platform === "win32") {
    await assert.rejects(
      terminateProcessTree(exitedChild, { forceMs: 1_000 }),
      /Windows process tree/,
    );
  } else {
    await terminateProcessTree(exitedChild, { graceMs: 50, forceMs: 50 });
  }
});

test("terminateProcessTree force-cleans a stubborn nested process tree", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "smoke-process-tree-"));
  const pidFile = path.join(directory, "descendants.json");
  const childScript = path.join(directory, "child.mjs");
  const parentScript = path.join(directory, "parent.mjs");
  let parent;

  try {
    await writeFile(
      childScript,
      `import { spawn } from "node:child_process";
import { writeFileSync } from "node:fs";
import process from "node:process";
const grandchild = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], {
  stdio: "ignore",
});
writeFileSync(process.argv[2], JSON.stringify({ child: process.pid, grandchild: grandchild.pid }));
if (process.platform !== "win32") process.on("SIGTERM", () => {});
setInterval(() => {}, 1000);
`,
      "utf8",
    );
    await writeFile(
      parentScript,
      `import { spawn } from "node:child_process";
import process from "node:process";
spawn(process.execPath, [process.argv[2], process.argv[3]], { stdio: "ignore" });
if (process.platform !== "win32") process.on("SIGTERM", () => {});
setInterval(() => {}, 1000);
`,
      "utf8",
    );

    parent = spawnManagedProcess(process.execPath, [parentScript, childScript, pidFile], {
      stdio: "ignore",
      windowsHide: true,
    });
    const descendants = await waitFor("nested process PIDs", async () => {
      const parsed = JSON.parse(await readFile(pidFile, "utf8"));
      return parsed.child && parsed.grandchild ? parsed : undefined;
    });
    const pids = [parent.pid, descendants.child, descendants.grandchild];
    assert.equal(pids.every((pid) => isProcessRunning(pid)), true);

    await terminateProcessTree(parent, { graceMs: 200, forceMs: 5_000 });

    await waitFor(
      "the complete process tree to exit",
      () => pids.every((pid) => !isProcessRunning(pid)),
      5_000,
    );
    assert.notEqual(parent.exitCode ?? parent.signalCode, null, "parent exit must be awaited");
  } finally {
    if (parent && isProcessRunning(parent.pid)) {
      if (process.platform === "win32") {
        const killer = spawn("taskkill", ["/PID", String(parent.pid), "/T", "/F"], {
          stdio: "ignore",
          windowsHide: true,
        });
        await new Promise((resolve) => killer.once("exit", resolve));
      } else {
        try {
          process.kill(-parent.pid, "SIGKILL");
        } catch {}
      }
    }
    await rm(directory, { recursive: true, force: true });
  }
});
