import { access, cp, mkdir, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import type { PersistedState } from "../types.js";
import type { RuntimePaths } from "./paths.js";

async function exists(target: string): Promise<boolean> {
  try {
    await access(target);
    return true;
  } catch {
    return false;
  }
}

async function writeJsonAtomically(target: string, value: unknown): Promise<void> {
  const temporary = `${target}.tmp`;
  await writeFile(temporary, `${JSON.stringify(value, null, 2)}\n`, "utf8");
  await rename(temporary, target);
}

export async function bootstrapRuntime(paths: RuntimePaths): Promise<void> {
  await mkdir(paths.root, { recursive: true });
  await mkdir(paths.workspaces, { recursive: true });
  await mkdir(paths.releases, { recursive: true });

  if (!(await exists(paths.canonicalSource))) {
    await cp(paths.seedSite, paths.canonicalSource, { recursive: true });
  }

  const initialRelease = path.join(paths.releases, "initial");
  if (!(await exists(initialRelease))) {
    await cp(paths.seedRelease, initialRelease, { recursive: true });
  }

  if (!(await exists(paths.currentReleaseFile))) {
    await writeJsonAtomically(paths.currentReleaseFile, { releaseId: "initial" });
  }

  if (!(await exists(paths.stateFile))) {
    const state: PersistedState = {
      version: 2,
      currentReleaseId: "initial",
      currentReleaseRevision: 0,
      jobs: [],
    };
    await writeJsonAtomically(paths.stateFile, state);
  }
}
