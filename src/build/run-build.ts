import { randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { access, lstat, mkdir, readdir, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import type { BuildResult } from "../types.js";

const MAX_LOG_CHARACTERS = 20_000;
const MAX_RELEASE_ENTRIES = 10_000;
const RELEASE_VALIDATION_TIMEOUT_MS = 15_000;
const BUILD_CONTAINER_LABEL = "com.yathuarul.build-together.role=generated-build";
const BUILD_VOLUME_LABEL = "com.yathuarul.build-together.role=generated-build-workspace";

interface CommandResult {
  code: number | null;
  log: string;
  stdout: string;
  timedOut: boolean;
}

export interface DockerBuildOptions {
  hostWorkspace: string;
  image: string;
  cpus: number;
  memory: string;
  pidsLimit: number;
  workspaceSize: string;
  maxReleaseBytes: number;
}

function appendLog(existing: string, chunk: Buffer | string): string {
  const combined = `${existing}${chunk.toString()}`;
  return combined.slice(-MAX_LOG_CHARACTERS);
}

function selectedEnvironment(names: string[]): NodeJS.ProcessEnv {
  const allowed = new Set(names.map((name) => name.toUpperCase()));
  const environment: NodeJS.ProcessEnv = {};
  for (const [name, value] of Object.entries(process.env)) {
    if (value !== undefined && allowed.has(name.toUpperCase())) {
      environment[name] = value;
    }
  }
  return environment;
}

function localBuildEnvironment(workspace: string): NodeJS.ProcessEnv {
  const environment = selectedEnvironment([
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

function dockerEnvironment(): NodeJS.ProcessEnv {
  return selectedEnvironment([
    "DOCKER_CERT_PATH",
    "DOCKER_CONFIG",
    "DOCKER_CONTEXT",
    "DOCKER_HOST",
    "DOCKER_TLS_VERIFY",
    "HOME",
    "LANG",
    "LC_ALL",
    "PATH",
    "SYSTEMROOT",
    "USERPROFILE",
    "WINDIR",
  ]);
}

function runProcess(options: {
  command: string;
  argumentsValue: string[];
  cwd?: string;
  env: NodeJS.ProcessEnv;
  display: string;
  timeoutMs: number;
  timeoutContainer?: string;
}): Promise<CommandResult> {
  return new Promise((resolve) => {
    const child = spawn(options.command, options.argumentsValue, {
      ...(options.cwd ? { cwd: options.cwd } : {}),
      env: options.env,
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
    });

    let log = `${options.display}\n`;
    let stdout = "";
    let timedOut = false;
    let settled = false;

    const timer = setTimeout(() => {
      timedOut = true;
      if (options.timeoutContainer) {
        void forceRemoveContainer(options.timeoutContainer);
      }
      child.kill("SIGKILL");
    }, options.timeoutMs);

    child.stdout.on("data", (chunk: Buffer) => {
      stdout = appendLog(stdout, chunk);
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
        log: appendLog(log, `\nUnable to start command: ${error.message}\n`),
        stdout,
        timedOut,
      });
    });

    child.on("close", (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ code, log, stdout, timedOut });
    });
  });
}

async function runLocalNpm(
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

  return runProcess({
    command: npmCommand,
    argumentsValue: commandArguments,
    cwd: workspace,
    env: localBuildEnvironment(workspace),
    display: `$ npm ${argumentsValue.join(" ")}`,
    timeoutMs,
  });
}

function runDocker(
  argumentsValue: string[],
  timeoutMs: number,
  display: string,
  timeoutContainer?: string,
): Promise<CommandResult> {
  return runProcess({
    command: "docker",
    argumentsValue,
    env: dockerEnvironment(),
    display,
    timeoutMs,
    ...(timeoutContainer ? { timeoutContainer } : {}),
  });
}

function forceRemoveContainer(containerName: string): Promise<void> {
  return new Promise((resolve) => {
    const child = spawn("docker", ["rm", "-f", containerName], {
      env: dockerEnvironment(),
      windowsHide: true,
      stdio: "ignore",
    });
    child.once("error", () => resolve());
    child.once("close", () => resolve());
  });
}

function forceRemoveVolume(volumeName: string): Promise<void> {
  return new Promise((resolve) => {
    const child = spawn("docker", ["volume", "rm", "-f", volumeName], {
      env: dockerEnvironment(),
      windowsHide: true,
      stdio: "ignore",
    });
    child.once("error", () => resolve());
    child.once("close", () => resolve());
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

async function validateOutputDirectory(
  root: string,
  maxReleaseBytes: number,
): Promise<void> {
  const pending = [root];
  const deadline = Date.now() + RELEASE_VALIDATION_TIMEOUT_MS;
  let entries = 0;
  let totalBytes = 0;

  while (pending.length > 0) {
    if (Date.now() > deadline) {
      throw new Error("Generated release validation timed out.");
    }
    const directory = pending.pop();
    if (!directory) continue;

    for (const entry of await readdir(directory, { withFileTypes: true })) {
      entries += 1;
      if (entries > MAX_RELEASE_ENTRIES) {
        throw new Error(
          `Generated release exceeds the ${MAX_RELEASE_ENTRIES}-entry limit.`,
        );
      }
      if (Date.now() > deadline) {
        throw new Error("Generated release validation timed out.");
      }

      const target = path.join(directory, entry.name);
      const details = await lstat(target);
      if (details.isSymbolicLink()) {
        throw new Error("Generated releases cannot contain symbolic links.");
      }
      if (details.isDirectory()) {
        pending.push(target);
        continue;
      }
      if (!details.isFile()) {
        throw new Error("Generated releases may contain only files and directories.");
      }

      totalBytes += details.size;
      if (totalBytes > maxReleaseBytes) {
        throw new Error(`Generated release exceeds the ${maxReleaseBytes}-byte limit.`);
      }
    }
  }

  if (!(await fileExists(path.join(root, "index.html")))) {
    throw new Error("Build finished without creating dist/index.html.");
  }
}

async function runLocalBuild(
  workspace: string,
  timeoutMs: number,
): Promise<BuildResult> {
  await mkdir(path.join(workspace, ".build-home"), { recursive: true });
  await mkdir(path.join(workspace, ".build-tmp"), { recursive: true });

  const install = await runLocalNpm(
    workspace,
    ["install", "--ignore-scripts", "--no-audit", "--no-fund"],
    timeoutMs,
  );
  if (install.code !== 0) {
    const suffix = install.timedOut ? "\nDependency installation timed out.\n" : "";
    return { ok: false, log: `${install.log}${suffix}`.slice(-MAX_LOG_CHARACTERS) };
  }

  const build = await runLocalNpm(workspace, ["run", "build"], timeoutMs);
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

async function runDockerBuild(
  workspace: string,
  timeoutMs: number,
  options: DockerBuildOptions,
): Promise<BuildResult> {
  const containerName = `build-together-${randomUUID()}`;
  const copyContainerName = `${containerName}-copy`;
  const workspaceVolume = `${containerName}-workspace`;
  const outputDirectory = path.join(workspace, ".build-output");
  const hostOutputDirectory = path.join(options.hostWorkspace, ".build-output");
  const memory = options.memory.toLowerCase();
  let combinedLog = "";

  const createArguments = [
    "create",
    "--name",
    containerName,
    "--label",
    BUILD_CONTAINER_LABEL,
    "--pull",
    "missing",
    "--network",
    "bridge",
    "--cpus",
    String(options.cpus),
    "--memory",
    memory,
    "--memory-swap",
    memory,
    "--pids-limit",
    String(options.pidsLimit),
    "--read-only",
    "--cap-drop",
    "ALL",
    "--security-opt",
    "no-new-privileges:true",
    "--user",
    "1000:1000",
    "--env",
    "CI=true",
    "--env",
    "HOME=/workspace/.build-home",
    "--env",
    "NPM_CONFIG_CACHE=/workspace/.build-tmp/npm-cache",
    "--env",
    "NPM_CONFIG_GLOBALCONFIG=/workspace/.build-home/global-npmrc",
    "--env",
    "NPM_CONFIG_IGNORE_SCRIPTS=true",
    "--env",
    "NPM_CONFIG_USERCONFIG=/workspace/.build-home/.npmrc",
    "--env",
    "TMPDIR=/tmp",
    "--mount",
    `type=volume,src=${workspaceVolume},dst=/workspace,volume-nocopy`,
    "--tmpfs",
    "/tmp:rw,noexec,nosuid,nodev,size=256m,uid=1000,gid=1000,mode=0700",
    "--mount",
    `type=bind,src=${options.hostWorkspace},dst=/input,readonly`,
    "--entrypoint",
    "/bin/sh",
    options.image,
    "-c",
    "trap 'exit 0' TERM INT; while :; do sleep 3600; done",
  ];

  try {
    const volume = await runDocker(
      [
        "volume",
        "create",
        "--driver",
        "local",
        "--label",
        BUILD_VOLUME_LABEL,
        "--opt",
        "type=tmpfs",
        "--opt",
        "device=tmpfs",
        "--opt",
        `o=size=${options.workspaceSize},uid=1000,gid=1000,mode=0700`,
        workspaceVolume,
      ],
      30_000,
      "$ create isolated generated-build workspace",
    );
    if (volume.code !== 0) {
      return { ok: false, log: volume.log.slice(-MAX_LOG_CHARACTERS) };
    }

    const created = await runDocker(
      createArguments,
      60_000,
      "$ docker create [isolated generated build]",
    );
    if (created.code !== 0) {
      return { ok: false, log: created.log.slice(-MAX_LOG_CHARACTERS) };
    }

    const started = await runDocker(
      ["start", containerName],
      30_000,
      "$ docker start [isolated generated build]",
      containerName,
    );
    if (started.code !== 0) {
      return { ok: false, log: started.log.slice(-MAX_LOG_CHARACTERS) };
    }

    const install = await runDocker(
      [
        "exec",
        "--workdir",
        "/workspace",
        containerName,
        "/bin/sh",
        "-ec",
        "cp -a /input/. /workspace/ && mkdir -p .build-home .build-tmp && npm install --ignore-scripts --no-audit --no-fund",
      ],
      timeoutMs,
      "$ npm install --ignore-scripts --no-audit --no-fund",
      containerName,
    );
    combinedLog = install.log;
    if (install.code !== 0) {
      const suffix = install.timedOut ? "\nDependency installation timed out.\n" : "";
      return { ok: false, log: `${combinedLog}${suffix}`.slice(-MAX_LOG_CHARACTERS) };
    }

    const disconnected = await runDocker(
      ["network", "disconnect", "bridge", containerName],
      30_000,
      "$ docker network disconnect [build network disabled]",
      containerName,
    );
    if (disconnected.code !== 0) {
      return {
        ok: false,
        log: `${combinedLog}\n${disconnected.log}`.slice(-MAX_LOG_CHARACTERS),
      };
    }

    const build = await runDocker(
      ["exec", "--workdir", "/workspace", containerName, "npm", "run", "build"],
      timeoutMs,
      "$ npm run build",
      containerName,
    );
    combinedLog = `${combinedLog}\n${build.log}`.slice(-MAX_LOG_CHARACTERS);
    if (build.code !== 0) {
      const suffix = build.timedOut ? "\nFrontend build timed out.\n" : "";
      return { ok: false, log: `${combinedLog}${suffix}`.slice(-MAX_LOG_CHARACTERS) };
    }

    const validation = await runDocker(
      [
        "exec",
        containerName,
        "/bin/sh",
        "-ec",
        `test -f /workspace/dist/index.html
entries="$(find /workspace/dist -xdev -printf . | wc -c)"
test "$entries" -le ${MAX_RELEASE_ENTRIES}
bytes="$(du -sb /workspace/dist | cut -f1)"
printf '%s %s\n' "$bytes" "$entries"`,
      ],
      30_000,
      "$ validate generated release",
      containerName,
    );
    const [releaseBytesText, releaseEntriesText] = validation.stdout.trim().split(/\s+/);
    const releaseBytes = Number.parseInt(releaseBytesText ?? "", 10);
    const releaseEntries = Number.parseInt(releaseEntriesText ?? "", 10);
    if (
      validation.code !== 0 ||
      !Number.isFinite(releaseBytes) ||
      releaseBytes > options.maxReleaseBytes ||
      !Number.isFinite(releaseEntries) ||
      releaseEntries > MAX_RELEASE_ENTRIES
    ) {
      return {
        ok: false,
        log: `${combinedLog}\nBuild output is missing or exceeds the release size or entry-count limit.`,
      };
    }

    const paused = await runDocker(
      ["pause", containerName],
      30_000,
      "$ freeze generated build filesystem",
      containerName,
    );
    if (paused.code !== 0) {
      return {
        ok: false,
        log: `${combinedLog}\n${paused.log}`.slice(-MAX_LOG_CHARACTERS),
      };
    }

    await rm(outputDirectory, { recursive: true, force: true });
    await mkdir(outputDirectory, { recursive: true });
    const copied = await runDocker(
      [
        "run",
        "--rm",
        "--name",
        copyContainerName,
        "--label",
        BUILD_CONTAINER_LABEL,
        "--network",
        "none",
        "--read-only",
        "--cap-drop",
        "ALL",
        "--security-opt",
        "no-new-privileges:true",
        "--user",
        "1000:1000",
        "--cpus",
        "0.25",
        "--memory",
        "128m",
        "--memory-swap",
        "128m",
        "--pids-limit",
        "64",
        "--mount",
        `type=volume,src=${workspaceVolume},dst=/input,readonly`,
        "--mount",
        `type=bind,src=${hostOutputDirectory},dst=/output`,
        "--entrypoint",
        "/bin/sh",
        options.image,
        "-ec",
        "cp -a /input/dist/. /output/",
      ],
      60_000,
      "$ copy validated release",
      copyContainerName,
    );
    if (copied.code !== 0) {
      return {
        ok: false,
        log: `${combinedLog}\n${copied.log}`.slice(-MAX_LOG_CHARACTERS),
      };
    }

    try {
      await validateOutputDirectory(outputDirectory, options.maxReleaseBytes);
    } catch (error) {
      await rm(outputDirectory, { recursive: true, force: true });
      const message = error instanceof Error ? error.message : String(error);
      return {
        ok: false,
        log: `${combinedLog}\nGenerated release rejected: ${message}`.slice(-MAX_LOG_CHARACTERS),
      };
    }

    return { ok: true, log: combinedLog, outputDirectory };
  } finally {
    await forceRemoveContainer(copyContainerName);
    await forceRemoveContainer(containerName);
    await forceRemoveVolume(workspaceVolume);
  }
}

export async function cleanupStaleBuildContainers(): Promise<void> {
  const listed = await runDocker(
    ["ps", "-aq", "--filter", `label=${BUILD_CONTAINER_LABEL}`],
    30_000,
    "$ find stale generated-build containers",
  );
  if (listed.code !== 0) throw new Error(listed.log);

  const identifiers = listed.stdout.split(/\s+/).filter(Boolean);
  if (identifiers.length > 0) {
    const removed = await runDocker(
      ["rm", "-f", ...identifiers],
      60_000,
      "$ remove stale generated-build containers",
    );
    if (removed.code !== 0) throw new Error(removed.log);
  }

  const listedVolumes = await runDocker(
    ["volume", "ls", "-q", "--filter", `label=${BUILD_VOLUME_LABEL}`],
    30_000,
    "$ find stale generated-build workspace volumes",
  );
  if (listedVolumes.code !== 0) throw new Error(listedVolumes.log);

  const volumes = listedVolumes.stdout.split(/\s+/).filter(Boolean);
  if (volumes.length === 0) return;

  const removedVolumes = await runDocker(
    ["volume", "rm", "-f", ...volumes],
    60_000,
    "$ remove stale generated-build workspace volumes",
  );
  if (removedVolumes.code !== 0) throw new Error(removedVolumes.log);
}

export async function runBuild(
  workspace: string,
  timeoutMs: number,
  dockerOptions?: DockerBuildOptions,
): Promise<BuildResult> {
  return dockerOptions
    ? runDockerBuild(workspace, timeoutMs, dockerOptions)
    : runLocalBuild(workspace, timeoutMs);
}
