import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { access, mkdtemp, mkdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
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
  verifyContaminatedBuildRecovery,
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

async function launchWindowsManagedTree(name) {
  const directory = await mkdtemp(path.join(os.tmpdir(), `${name}-`));
  const pidFile = path.join(directory, "descendants.json");
  const childScript = path.join(directory, "child.mjs");
  const leaderScript = path.join(directory, "leader.mjs");
  await writeFile(
    childScript,
    `import { spawn } from "node:child_process";
import { writeFileSync } from "node:fs";
import process from "node:process";
const grandchild = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], {
  stdio: "ignore",
});
writeFileSync(process.argv[2], JSON.stringify({
  leader: Number(process.argv[3]),
  child: process.pid,
  grandchild: grandchild.pid,
}));
if (process.send) process.send("ready");
setInterval(() => {}, 1000);
`,
    "utf8",
  );
  await writeFile(
    leaderScript,
    `import { spawn } from "node:child_process";
import process from "node:process";
spawn(process.execPath, [process.argv[2], process.argv[3], String(process.pid)], {
  stdio: ["ignore", "ignore", "ignore", "ipc"],
});
setInterval(() => {}, 1000);
`,
    "utf8",
  );

  const supervisor = spawnManagedProcess(
    process.execPath,
    [leaderScript, childScript, pidFile],
    { stdio: "ignore", windowsHide: true },
  );
  const descendants = await waitFor(`${name} process PIDs`, async () => {
    const parsed = JSON.parse(await readFile(pidFile, "utf8"));
    return parsed.leader && parsed.child && parsed.grandchild ? parsed : undefined;
  });
  const jobPids = [descendants.leader, descendants.child, descendants.grandchild];
  assert.equal(
    jobPids.every((pid) => isProcessRunning(pid)),
    true,
    "the target job tree must be running before termination is injected",
  );
  return { directory, jobPids, supervisor };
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

test("a failed canary assertion restores and verifies a clean client build", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "smoke-build-recovery-"));
  const artifact = path.join(directory, "index.html");
  let cleanBuilds = 0;
  try {
    await assert.rejects(
      verifyContaminatedBuildRecovery({
        buildContaminated: () => writeFile(artifact, "contaminated", "utf8"),
        assertContaminated: () => {
          throw new Error("canary assertion failed");
        },
        buildClean: async () => {
          cleanBuilds += 1;
          await writeFile(artifact, "verified clean", "utf8");
        },
        verifyClean: async () => {
          assert.equal(await readFile(artifact, "utf8"), "verified clean");
        },
        removeOutput: () => rm(directory, { recursive: true, force: true }),
      }),
      /canary assertion failed/,
    );
    assert.equal(cleanBuilds, 1);
    assert.equal(await readFile(artifact, "utf8"), "verified clean");
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("failed clean-build recovery removes the contaminated output", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "smoke-build-removal-"));
  const artifact = path.join(directory, "index.html");
  try {
    await assert.rejects(
      verifyContaminatedBuildRecovery({
        buildContaminated: () => writeFile(artifact, "contaminated", "utf8"),
        assertContaminated: () => {
          throw new Error("scan failed");
        },
        buildClean: () => Promise.reject(new Error("rebuild failed")),
        verifyClean: () => Promise.reject(new Error("must not run")),
        removeOutput: () => rm(directory, { recursive: true, force: true }),
      }),
      /scan failed/,
    );
    await assert.rejects(access(directory), { code: "ENOENT" });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("a failed clean scan retries the build and leaves verified output", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "smoke-scan-recovery-"));
  const artifact = path.join(directory, "index.html");
  let cleanBuilds = 0;
  let cleanScans = 0;
  try {
    await assert.rejects(
      verifyContaminatedBuildRecovery({
        buildContaminated: () => writeFile(artifact, "canary", "utf8"),
        assertContaminated: () => Promise.resolve(),
        buildClean: async () => {
          cleanBuilds += 1;
          await writeFile(artifact, `clean-${cleanBuilds}`, "utf8");
        },
        verifyClean: async () => {
          cleanScans += 1;
          if (cleanScans === 1) throw new Error("clean scan failed");
          assert.equal(await readFile(artifact, "utf8"), "clean-2");
        },
        removeOutput: () => rm(directory, { recursive: true, force: true }),
      }),
      /clean scan failed/,
    );
    assert.equal(cleanBuilds, 2);
    assert.equal(cleanScans, 2);
    assert.equal(await readFile(artifact, "utf8"), "clean-2");
  } finally {
    await rm(directory, { recursive: true, force: true });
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
      await terminateProcessTree(parent, { graceMs: 50, forceMs: 5_000 }).catch(() => {});
    }
    await rm(directory, { recursive: true, force: true });
  }
});

for (const scenario of [
  {
    name: "spawn failure",
    invoke() {
      const error = Object.assign(new Error("injected terminator spawn failure"), {
        code: "ENOENT",
      });
      return { error, terminate: async () => { throw error; } };
    },
  },
  {
    name: "timeout",
    invoke() {
      const error = new Error("Timed out while terminating the Windows job object.");
      return { error, terminate: async () => { throw error; } };
    },
  },
  {
    name: "exit 125",
    invoke() {
      return {
        error: undefined,
        terminate: async () => ({ code: 125, signal: null }),
      };
    },
  },
]) {
  test(
    `a Windows terminator ${scenario.name} still destroys and awaits the supervised job tree`,
    { skip: process.platform !== "win32" },
    async () => {
      const fixture = await launchWindowsManagedTree(
        `smoke-windows-${scenario.name.replaceAll(" ", "-")}`,
      );
      const supervisorPid = fixture.supervisor.pid;
      const injected = scenario.invoke();
      try {
        await assert.rejects(
          terminateProcessTree(fixture.supervisor, {
            forceMs: 5_000,
            runWindowsJobTermination: injected.terminate,
          }),
          (error) => {
            if (injected.error) assert.equal(error, injected.error);
            else assert.match(error.message, /exit code 125/);
            return true;
          },
        );
        await waitFor(
          "the supervisor and injected-failure job tree to exit",
          () => !isProcessRunning(supervisorPid) &&
            fixture.jobPids.every((pid) => !isProcessRunning(pid)),
        );
        assert.notEqual(
          fixture.supervisor.exitCode ?? fixture.supervisor.signalCode,
          null,
          "the supervisor exit must be awaited before preserving the helper failure",
        );
      } finally {
        if (isProcessRunning(supervisorPid)) {
          await terminateProcessTree(fixture.supervisor, { forceMs: 5_000 }).catch(() => {});
        }
        for (const pid of fixture.jobPids) {
          if (!isProcessRunning(pid)) continue;
          try {
            process.kill(pid, "SIGKILL");
          } catch {}
        }
        await rm(fixture.directory, { recursive: true, force: true });
      }
    },
  );
}

test(
  "Windows helper and supervisor failures retain both causes",
  { skip: process.platform !== "win32" },
  async () => {
    const helperError = new Error("injected helper failure");
    const supervisorError = new Error("injected supervisor kill failure");
    const child = Object.assign(new EventEmitter(), {
      pid: 2_147_480_002,
      exitCode: null,
      signalCode: null,
      managedJob: { name: "test-job", readyEventName: "test-ready" },
      kill() {
        throw supervisorError;
      },
    });

    await assert.rejects(
      terminateProcessTree(child, {
        forceMs: 10,
        runWindowsJobTermination: async () => { throw helperError; },
      }),
      (error) => {
        assert.equal(error instanceof AggregateError, true);
        assert.match(error.message, /termination and supervisor fallback both failed/i);
        assert.equal(error.errors[0], helperError);
        assert.equal(error.errors[1] instanceof AggregateError, true);
        assert.equal(error.errors[1].errors[0], supervisorError);
        assert.match(error.errors[1].errors[1].message, /Failed to stop.*supervisor/);
        return true;
      },
    );
  },
);

test(
  "a Windows job cleans persistent descendants after the target leader exits",
  { skip: process.platform !== "win32" },
  async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), "smoke-exited-leader-"));
    const pidFile = path.join(directory, "descendants.json");
    const childScript = path.join(directory, "child.mjs");
    const leaderScript = path.join(directory, "leader.mjs");
    let supervisor;
    let pids = [];

    try {
      await writeFile(
        childScript,
        `import { spawn } from "node:child_process";
import { writeFileSync } from "node:fs";
import process from "node:process";
const grandchild = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], {
  stdio: "ignore",
});
writeFileSync(process.argv[2], JSON.stringify({
  leader: Number(process.argv[3]),
  child: process.pid,
  grandchild: grandchild.pid,
}));
if (process.send) process.send("ready");
setInterval(() => {}, 1000);
`,
        "utf8",
      );
      await writeFile(
        leaderScript,
        `import { spawn } from "node:child_process";
import process from "node:process";
const child = spawn(process.execPath, [process.argv[2], process.argv[3], String(process.pid)], {
  stdio: ["ignore", "ignore", "ignore", "ipc"],
});
child.once("message", () => setTimeout(() => process.exit(0), 500));
setTimeout(() => process.exit(124), 5000);
`,
        "utf8",
      );

      supervisor = spawnManagedProcess(
        process.execPath,
        [leaderScript, childScript, pidFile],
        { stdio: "ignore", windowsHide: true },
      );
      const descendants = await waitFor("exited-leader process PIDs", async () => {
        const parsed = JSON.parse(await readFile(pidFile, "utf8"));
        return parsed.leader && parsed.child && parsed.grandchild ? parsed : undefined;
      });
      pids = [descendants.leader, descendants.child, descendants.grandchild];
      assert.equal(
        pids.every((pid) => isProcessRunning(pid)),
        true,
        "leader, child, and grandchild must all be observed before leader exit",
      );

      await waitFor("the target leader to exit", () => !isProcessRunning(descendants.leader));
      await waitFor(
        "the job-object supervisor to finish cleanup",
        () => supervisor.exitCode !== null || supervisor.signalCode !== null,
      );
      await waitFor(
        "every descendant of the exited leader to disappear",
        () => pids.every((pid) => !isProcessRunning(pid)),
      );
    } finally {
      if (supervisor && isProcessRunning(supervisor.pid)) {
        await terminateProcessTree(supervisor, { forceMs: 5_000 }).catch(() => {});
      }
      for (const pid of pids) {
        if (!isProcessRunning(pid)) continue;
        try {
          process.kill(pid, "SIGKILL");
        } catch {}
      }
      await rm(directory, { recursive: true, force: true });
    }
  },
);
