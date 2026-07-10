import { access, mkdir } from "node:fs/promises";
import { spawn } from "node:child_process";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import type { BuildResult } from "../types.js";

const MAX_LOG_CHARACTERS = 20_000;

interface CommandResult {
  code: number | null;
  log: string;
  timedOut: boolean;
}

function appendLog(existing: string, chunk: Buffer | string): string {
  const combined = `${existing}${chunk.toString()}`;
  return combined.slice(-MAX_LOG_CHARACTERS);
}

function buildEnvironment(workspace: string): NodeJS.ProcessEnv {
  const passthrough = new Set([
    "COMSPEC",
    "LANG",
    "LC_ALL",
    "NUMBER_OF_PROCESSORS",
    "OS",
    "PATH",
    "PATHEXT",
    "PROCESSOR_ARCHITECTURE",
    "SYSTEMROOT",
    "WINDIR",
  ]);
  const environment: NodeJS.ProcessEnv = {};
  for (const [name, value] of Object.entries(process.env)) {
    if (value !== undefined && passthrough.has(name.toUpperCase())) {
      environment[name] = value;
    }
  }

  const buildHome = path.join(workspace, ".build-home");
  const buildTemporary = path.join(workspace, ".build-tmp");
  return {
    ...environment,
    APPDATA: path.join(buildHome, "AppData", "Roaming"),
    CI: "true",
    HOME: buildHome,
    LOCALAPPDATA: path.join(buildHome, "AppData", "Local"),
    NPM_CONFIG_CACHE: path.join(os.tmpdir(), "build-a-website-together-npm-cache"),
    NPM_CONFIG_GLOBALCONFIG: path.join(buildHome, "global-npmrc"),
    NPM_CONFIG_IGNORE_SCRIPTS: "true",
    NPM_CONFIG_USERCONFIG: path.join(buildHome, ".npmrc"),
    TEMP: buildTemporary,
    TMP: buildTemporary,
    USERPROFILE: buildHome,
  };
}

async function runCommand(
  workspace: string,
  argumentsValue: string[],
  timeoutMs: number,
): Promise<CommandResult> {
  const npmCommand = process.platform === "win32"
    ? process.env.ComSpec || "cmd.exe"
    : "npm";
  const commandArguments = process.platform === "win32"
    ? ["/d", "/s", "/c", "npm", ...argumentsValue]
    : argumentsValue;

  return new Promise((resolve) => {
    const child = spawn(npmCommand, commandArguments, {
      cwd: workspace,
      env: buildEnvironment(workspace),
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
    });

    let log = `$ npm ${argumentsValue.join(" ")}\n`;
    let timedOut = false;
    let settled = false;

    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGKILL");
    }, timeoutMs);

    child.stdout.on("data", (chunk: Buffer) => {
      log = appendLog(log, chunk);
    });
    child.stderr.on("data", (chunk: Buffer) => {
      log = appendLog(log, chunk);
    });

    child.on("error", (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({
        code: null,
        log: appendLog(log, `\nUnable to start npm: ${error.message}\n`),
        timedOut,
      });
    });

    child.on("close", (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ code, log, timedOut });
    });
  });
}

async function fileExists(target: string): Promise<boolean> {
  try {
    await access(target);
    return true;
  } catch {
    return false;
  }
}

export async function runBuild(
  workspace: string,
  timeoutMs: number,
): Promise<BuildResult> {
  await mkdir(path.join(workspace, ".build-home"), { recursive: true });
  await mkdir(path.join(workspace, ".build-tmp"), { recursive: true });

  const install = await runCommand(
    workspace,
    ["install", "--ignore-scripts", "--no-audit", "--no-fund"],
    timeoutMs,
  );
  if (install.code !== 0) {
    const suffix = install.timedOut ? "\nDependency installation timed out.\n" : "";
    return { ok: false, log: `${install.log}${suffix}`.slice(-MAX_LOG_CHARACTERS) };
  }

  const build = await runCommand(workspace, ["run", "build"], timeoutMs);
  const combinedLog = `${install.log}\n${build.log}`.slice(-MAX_LOG_CHARACTERS);
  if (build.code !== 0) {
    const suffix = build.timedOut ? "\nFrontend build timed out.\n" : "";
    return { ok: false, log: `${combinedLog}${suffix}`.slice(-MAX_LOG_CHARACTERS) };
  }

  const outputDirectory = path.join(workspace, "dist");
  if (!(await fileExists(path.join(outputDirectory, "index.html")))) {
    return {
      ok: false,
      log: `${combinedLog}\nBuild finished without creating dist/index.html.`,
    };
  }

  return { ok: true, log: combinedLog, outputDirectory };
}
