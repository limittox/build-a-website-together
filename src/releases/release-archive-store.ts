import { randomUUID } from "node:crypto";
import { access, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import process from "node:process";
import path from "node:path";
import {
  GENERATION_CATEGORIES,
  type GenerationCategory,
} from "../shared/contracts.js";
import type { Job } from "../types.js";
import type { RuntimePaths } from "../runtime/paths.js";
import { fallbackGenerationTitle } from "./generation-metadata.js";
import { isReleaseId } from "./release-catalog.js";

export type ManifestThumbnailState = "pending" | "ready" | "failed";

export interface ReleaseArchiveManifestV1 {
  schemaVersion: 1;
  releaseId: string;
  jobId: string;
  prompt: string;
  title: string;
  category: GenerationCategory;
  status: "published" | "published_error";
  publishedAt: string;
  thumbnail: {
    state: ManifestThumbnailState;
    updatedAt?: string;
    lastError?: string;
  };
}

export interface InitialReleaseArchiveMetadata {
  jobId: string;
  prompt: string;
  title: string;
  category: GenerationCategory;
  status: "published" | "published_error";
  publishedAt: string;
}

export type PublishedJob = Job & {
  releaseId: string;
  status: "published" | "published_error";
};

const MAX_RELEASE_ID_CHARACTERS = 128;
const MAX_JOB_ID_CHARACTERS = 128;
const MAX_PROMPT_CHARACTERS = 8_000;
const MAX_TITLE_CHARACTERS = 80;
const MAX_ERROR_CHARACTERS = 1_000;
const categories = new Set<string>(GENERATION_CATEGORIES);
const thumbnailStates = new Set<ManifestThumbnailState>([
  "pending",
  "ready",
  "failed",
]);
const statuses = new Set<ReleaseArchiveManifestV1["status"]>([
  "published",
  "published_error",
]);
const ISO_TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/u;

interface ArchivePaths {
  archiveDirectory: string;
  manifestPath: string;
  thumbnailPath: string;
}

function isBoundedString(value: unknown, maximum: number): value is string {
  if (typeof value !== "string") return false;
  const length = Array.from(value).length;
  return length > 0 && length <= maximum;
}

function isIsoTimestamp(value: unknown): value is string {
  return typeof value === "string" &&
    ISO_TIMESTAMP.test(value) &&
    !Number.isNaN(Date.parse(value)) &&
    new Date(value).toISOString() === value;
}

function parseManifest(
  value: unknown,
  releaseId: string,
): ReleaseArchiveManifestV1 | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const manifest = value as Record<string, unknown>;
  if (
    manifest.schemaVersion !== 1 ||
    manifest.releaseId !== releaseId ||
    !isBoundedString(manifest.releaseId, MAX_RELEASE_ID_CHARACTERS) ||
    !isBoundedString(manifest.jobId, MAX_JOB_ID_CHARACTERS) ||
    !isBoundedString(manifest.prompt, MAX_PROMPT_CHARACTERS) ||
    !isBoundedString(manifest.title, MAX_TITLE_CHARACTERS) ||
    typeof manifest.category !== "string" ||
    !categories.has(manifest.category) ||
    typeof manifest.status !== "string" ||
    !statuses.has(manifest.status as ReleaseArchiveManifestV1["status"]) ||
    !isIsoTimestamp(manifest.publishedAt) ||
    typeof manifest.thumbnail !== "object" ||
    manifest.thumbnail === null
  ) {
    return undefined;
  }

  const thumbnail = manifest.thumbnail as Record<string, unknown>;
  if (
    typeof thumbnail.state !== "string" ||
    !thumbnailStates.has(thumbnail.state as ManifestThumbnailState) ||
    (thumbnail.updatedAt !== undefined && !isIsoTimestamp(thumbnail.updatedAt)) ||
    (thumbnail.lastError !== undefined &&
      !isBoundedString(thumbnail.lastError, MAX_ERROR_CHARACTERS))
  ) {
    return undefined;
  }

  return {
    schemaVersion: 1,
    releaseId,
    jobId: manifest.jobId,
    prompt: manifest.prompt,
    title: manifest.title,
    category: manifest.category as GenerationCategory,
    status: manifest.status as ReleaseArchiveManifestV1["status"],
    publishedAt: manifest.publishedAt,
    thumbnail: {
      state: thumbnail.state as ManifestThumbnailState,
      ...(thumbnail.updatedAt !== undefined
        ? { updatedAt: thumbnail.updatedAt as string }
        : {}),
      ...(thumbnail.lastError !== undefined
        ? { lastError: thumbnail.lastError as string }
        : {}),
    },
  };
}

async function exists(target: string): Promise<boolean> {
  try {
    await access(target);
    return true;
  } catch {
    return false;
  }
}

export class ReleaseArchiveStore {
  readonly #paths: RuntimePaths;

  constructor(paths: RuntimePaths) {
    this.#paths = paths;
  }

  async read(releaseId: string): Promise<ReleaseArchiveManifestV1 | undefined> {
    const paths = this.#archivePaths(releaseId, false);
    if (!paths) return undefined;

    try {
      const parsed: unknown = JSON.parse(await readFile(paths.manifestPath, "utf8"));
      const manifest = parseManifest(parsed, releaseId);
      if (!manifest) this.#warnMalformed(releaseId);
      return manifest;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
      this.#warnMalformed(releaseId);
      return undefined;
    }
  }

  async writeInitial(
    releaseId: string,
    metadata: InitialReleaseArchiveMetadata,
  ): Promise<ReleaseArchiveManifestV1> {
    const paths = this.#requireArchivePaths(releaseId);
    const manifest: ReleaseArchiveManifestV1 = {
      schemaVersion: 1,
      releaseId,
      jobId: metadata.jobId,
      prompt: metadata.prompt,
      title: metadata.title,
      category: metadata.category,
      status: metadata.status,
      publishedAt: metadata.publishedAt,
      thumbnail: { state: "pending" },
    };
    if (!parseManifest(manifest, releaseId)) {
      throw new Error("Release archive manifest metadata is invalid.");
    }

    await mkdir(paths.archiveDirectory, { recursive: true });
    await this.#writeJson(paths.manifestPath, manifest);
    return manifest;
  }

  async ensureLegacy(
    job: PublishedJob,
  ): Promise<ReleaseArchiveManifestV1 | undefined> {
    const existing = await this.read(job.releaseId);
    if (existing) return existing;
    if (!(await this.releaseExists(job.releaseId))) return undefined;
    return this.writeInitial(job.releaseId, {
      jobId: job.id,
      prompt: job.prompt,
      title: fallbackGenerationTitle(job.prompt),
      category: "experiment",
      status: job.status,
      publishedAt: job.finishedAt || job.createdAt,
    });
  }

  async writeThumbnail(releaseId: string, jpeg: Buffer): Promise<void> {
    const paths = this.#requireArchivePaths(releaseId);
    const manifest = await this.read(releaseId);
    if (!manifest) throw new Error(`No valid archive manifest exists for ${releaseId}.`);

    await mkdir(paths.archiveDirectory, { recursive: true });
    await this.#writeFile(paths.thumbnailPath, jpeg);
    await this.#writeManifest(paths.manifestPath, {
      ...manifest,
      thumbnail: {
        state: "ready",
        updatedAt: new Date().toISOString(),
      },
    });
  }

  async markThumbnailFailed(releaseId: string, error: unknown): Promise<void> {
    const paths = this.#requireArchivePaths(releaseId);
    const manifest = await this.read(releaseId);
    if (!manifest) throw new Error(`No valid archive manifest exists for ${releaseId}.`);

    await this.#writeManifest(paths.manifestPath, {
      ...manifest,
      thumbnail: {
        state: "failed",
        updatedAt: new Date().toISOString(),
        lastError: (String(error) || "Unknown thumbnail failure")
          .slice(0, MAX_ERROR_CHARACTERS),
      },
    });
  }

  async readyThumbnailPath(releaseId: string): Promise<string | undefined> {
    const paths = this.#archivePaths(releaseId, false);
    if (!paths) return undefined;
    const manifest = await this.read(releaseId);
    if (manifest?.thumbnail.state !== "ready") return undefined;
    return await exists(paths.thumbnailPath) ? paths.thumbnailPath : undefined;
  }

  async releaseExists(releaseId: string): Promise<boolean> {
    const paths = this.#archivePaths(releaseId, false);
    return paths ? exists(path.dirname(paths.archiveDirectory)) : false;
  }

  #archivePaths(releaseId: string, required: boolean): ArchivePaths | undefined {
    if (!isReleaseId(releaseId)) {
      if (required) throw new Error("Release archive paths require a valid release ID.");
      return undefined;
    }
    const archiveDirectory = path.join(this.#paths.releases, releaseId, ".archive");
    return {
      archiveDirectory,
      manifestPath: path.join(archiveDirectory, "manifest.json"),
      thumbnailPath: path.join(archiveDirectory, "thumbnail.jpg"),
    };
  }

  #requireArchivePaths(releaseId: string): ArchivePaths {
    const paths = this.#archivePaths(releaseId, true);
    if (!paths) throw new Error("Release archive paths require a valid release ID.");
    return paths;
  }

  async #writeManifest(
    manifestPath: string,
    manifest: ReleaseArchiveManifestV1,
  ): Promise<void> {
    if (!parseManifest(manifest, manifest.releaseId)) {
      throw new Error("Release archive manifest metadata is invalid.");
    }
    await this.#writeJson(manifestPath, manifest);
  }

  async #writeJson(target: string, value: ReleaseArchiveManifestV1): Promise<void> {
    await this.#writeFile(target, `${JSON.stringify(value, null, 2)}\n`, "utf8");
  }

  async #writeFile(
    target: string,
    contents: string | Buffer,
    encoding?: BufferEncoding,
  ): Promise<void> {
    const temporary = `${target}.tmp-${process.pid}-${randomUUID()}`;
    await writeFile(temporary, contents, encoding);
    await rename(temporary, target);
  }

  #warnMalformed(releaseId: string): void {
    console.warn(`Ignoring malformed release archive manifest for ${releaseId}.`);
  }
}
