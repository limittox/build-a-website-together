import { spawn } from "node:child_process";
import { lstat, readFile, readdir } from "node:fs/promises";
import path from "node:path";
import process from "node:process";

function hasExited(child) {
  return child.exitCode !== null || child.signalCode !== null;
}

function wait(milliseconds) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

export function isProcessRunning(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error?.code === "EPERM";
  }
}

function isProcessGroupRunning(pid) {
  try {
    process.kill(-pid, 0);
    return true;
  } catch (error) {
    return error?.code === "EPERM";
  }
}

async function waitForChildExit(child, timeoutMs) {
  if (hasExited(child)) return true;
  return new Promise((resolve) => {
    const finish = (result) => {
      clearTimeout(timer);
      child.off("exit", onExit);
      child.off("error", onError);
      resolve(result);
    };
    const onExit = () => finish(true);
    const onError = () => finish(hasExited(child) || !child.pid);
    const timer = setTimeout(() => finish(false), timeoutMs);
    child.once("exit", onExit);
    child.once("error", onError);
  });
}

async function waitForProcessGroupExit(pid, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (isProcessGroupRunning(pid) && Date.now() < deadline) {
    await wait(25);
  }
  return !isProcessGroupRunning(pid);
}

function signalProcessGroup(pid, signal) {
  try {
    process.kill(-pid, signal);
  } catch (error) {
    if (error?.code !== "ESRCH") throw error;
  }
}

async function runTaskkill(pid, timeoutMs) {
  const killer = spawn("taskkill", ["/PID", String(pid), "/T", "/F"], {
    stdio: "ignore",
    windowsHide: true,
  });
  let timedOut = false;
  const result = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      timedOut = true;
      killer.kill();
    }, timeoutMs);
    killer.once("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    killer.once("exit", (code, signal) => {
      clearTimeout(timer);
      resolve({ code, signal });
    });
  });
  if (timedOut) throw new Error("Timed out while terminating the Windows process tree.");
  return result;
}

export function spawnManagedProcess(command, args, options = {}) {
  return spawn(command, args, {
    ...options,
    detached: process.platform !== "win32",
  });
}

export function createClientCanaryPlugin(environmentName) {
  return {
    name: "smoke-client-build-canary",
    transformIndexHtml() {
      const value = process.env[environmentName];
      if (!value) throw new Error("The client-build canary value is unavailable.");
      return [{
        tag: "meta",
        attrs: { name: environmentName, content: value },
        injectTo: "head",
      }];
    },
  };
}

export async function terminateProcessTree(child, { graceMs = 5_000, forceMs = 5_000 } = {}) {
  if (!child?.pid) return;

  if (process.platform === "win32") {
    const result = await runTaskkill(child.pid, forceMs);
    const childExited = await waitForChildExit(child, forceMs);
    if (result.code !== 0 || !childExited) {
      throw new Error("Failed to terminate the complete Windows process tree.");
    }
    return;
  }

  const pid = child.pid;
  signalProcessGroup(pid, "SIGTERM");
  const [childExitedGracefully, groupExitedGracefully] = await Promise.all([
    waitForChildExit(child, graceMs),
    waitForProcessGroupExit(pid, graceMs),
  ]);
  if (childExitedGracefully && groupExitedGracefully) return;

  signalProcessGroup(pid, "SIGKILL");
  const [childExited, groupExited] = await Promise.all([
    waitForChildExit(child, forceMs),
    waitForProcessGroupExit(pid, forceMs),
  ]);
  if (!childExited || !groupExited) {
    throw new Error("Failed to terminate the complete POSIX process group.");
  }
}

function containsForbiddenValue(value, forbidden) {
  for (const candidate of forbidden) {
    if (candidate.value && value.includes(candidate.value)) return candidate;
  }
  return undefined;
}

export async function scanBuildDirectory(root, forbidden) {
  let fileCount = 0;
  let entryCount = 0;

  async function scan(entryPath) {
    const stats = await lstat(entryPath);
    if (stats.isSymbolicLink()) {
      throw new Error("Built client contains a symbolic link; refusing the secret scan.");
    }

    const relativePath = path.relative(root, entryPath);
    const pathMatch = containsForbiddenValue(relativePath, forbidden);
    if (pathMatch) {
      throw new Error(`Built client contains forbidden ${pathMatch.label}.`);
    }

    if (stats.isDirectory()) {
      if (entryPath !== root) entryCount += 1;
      for (const name of await readdir(entryPath)) {
        await scan(path.join(entryPath, name));
      }
      return;
    }

    entryCount += 1;
    if (!stats.isFile()) {
      throw new Error("Built client contains an unsupported filesystem entry.");
    }
    fileCount += 1;
    const contents = await readFile(entryPath);
    const contentMatch = containsForbiddenValue(contents, forbidden);
    if (contentMatch) {
      throw new Error(`Built client contains forbidden ${contentMatch.label}.`);
    }
  }

  await scan(root);
  if (fileCount === 0) throw new Error("The Vite client build contains no regular files.");
  return { entryCount, fileCount };
}
