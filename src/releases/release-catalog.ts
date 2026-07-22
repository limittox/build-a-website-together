import { lstat, readdir, rm, stat } from "node:fs/promises";
import path from "node:path";
import type { RuntimePaths } from "../runtime/paths.js";

export interface ReleaseArtifact {
  id: string;
  modifiedAt: number;
  sizeBytes: number;
}

export interface ReleaseRetentionLimits {
  maxReleases: number;
  maxStorageBytes: number;
}

export function isReleaseId(value: string): boolean {
  return /^[a-zA-Z0-9-]+$/.test(value);
}

async function directoryBytes(root: string): Promise<number> {
  const pending = [root];
  let bytes = 0;
  while (pending.length > 0) {
    const directory = pending.pop();
    if (!directory) continue;
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const target = path.join(directory, entry.name);
      const details = await lstat(target);
      if (details.isDirectory()) pending.push(target);
      else if (details.isFile()) bytes += details.size;
    }
  }
  return bytes;
}

export class ReleaseCatalog {
  readonly #paths: RuntimePaths;

  constructor(paths: RuntimePaths) {
    this.#paths = paths;
  }

  async list(): Promise<ReleaseArtifact[]> {
    const entries = await readdir(this.#paths.releases, { withFileTypes: true });
    const releases = await Promise.all(entries
      .filter((entry) => entry.isDirectory() && isReleaseId(entry.name))
      .map(async (entry) => {
        const target = path.join(this.#paths.releases, entry.name);
        return {
          id: entry.name,
          modifiedAt: (await stat(target)).mtimeMs,
          sizeBytes: await directoryBytes(target),
        };
      }));
    return releases.sort((left, right) => right.modifiedAt - left.modifiedAt);
  }

  async availableIds(): Promise<Set<string>> {
    const entries = await readdir(this.#paths.releases, { withFileTypes: true });
    return new Set(entries
      .filter((entry) => entry.isDirectory() && isReleaseId(entry.name))
      .map((entry) => entry.name));
  }

  async prune(
    currentReleaseId: string,
    limits: ReleaseRetentionLimits,
  ): Promise<void> {
    const releases = await this.list();
    const protectedIds = new Set(["initial", currentReleaseId]);
    const keep = new Set<string>();
    let bytes = 0;

    for (const release of releases) {
      if (!protectedIds.has(release.id)) continue;
      keep.add(release.id);
      bytes += release.sizeBytes;
    }
    for (const release of releases) {
      if (keep.has(release.id)) continue;
      const fitsCount = keep.size < limits.maxReleases;
      const fitsStorage = bytes + release.sizeBytes <= limits.maxStorageBytes;
      if (!fitsCount || !fitsStorage) continue;
      keep.add(release.id);
      bytes += release.sizeBytes;
    }

    await Promise.all(releases
      .filter((release) => !keep.has(release.id))
      .map((release) => rm(
        path.join(this.#paths.releases, release.id),
        { recursive: true, force: true },
      )));
  }
}
