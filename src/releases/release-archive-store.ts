import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import {
  lstat,
  mkdir,
  open,
  realpath,
  rename,
  rm,
} from "node:fs/promises";
import process from "node:process";
import path from "node:path";
import {
  GENERATION_CATEGORIES,
  MAX_DURABLE_PROMPT_CODE_POINTS,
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
const MAX_TITLE_CHARACTERS = 80;
const MAX_ERROR_CHARACTERS = 1_000;
const MAX_THUMBNAIL_BYTES = 10_000_000;
// JSON may encode every schema-bounded code point as a six-byte `\uXXXX`
// escape. Prompt (48 KiB), title/error/identities (< 9 KiB), and formatting
// remain comfortably below this conservative, abuse-resistant ceiling.
export const MAX_RELEASE_ARCHIVE_MANIFEST_BYTES = 128 * 1_024;
const NO_FOLLOW = "O_NOFOLLOW" in constants ? constants.O_NOFOLLOW : 0;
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
  releaseId: string;
  releaseDirectory: string;
  archiveDirectory: string;
  manifestPath: string;
  thumbnailPath: string;
  resolvedArchiveDirectory: string;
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

function samePath(left: string, right: string): boolean {
  const normalizedLeft = path.resolve(left);
  const normalizedRight = path.resolve(right);
  return process.platform === "win32"
    ? normalizedLeft.toLowerCase() === normalizedRight.toLowerCase()
    : normalizedLeft === normalizedRight;
}

function isMissing(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException).code;
  return code === "ENOENT" || code === "ENOTDIR";
}

function durableLegacyPrompt(prompt: string): string {
  return Array.from(prompt).slice(0, MAX_DURABLE_PROMPT_CODE_POINTS).join("");
}

function parseManifest(
  value: unknown,
  releaseId: string,
  expectedJobId?: string,
): ReleaseArchiveManifestV1 | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const manifest = value as Record<string, unknown>;
  if (
    manifest.schemaVersion !== 1 ||
    manifest.releaseId !== releaseId ||
    (expectedJobId !== undefined && manifest.jobId !== expectedJobId) ||
    !isBoundedString(manifest.releaseId, MAX_RELEASE_ID_CHARACTERS) ||
    !isBoundedString(manifest.jobId, MAX_JOB_ID_CHARACTERS) ||
    !isBoundedString(manifest.prompt, MAX_DURABLE_PROMPT_CODE_POINTS) ||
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

export class ReleaseArchiveStore {
  readonly #paths: RuntimePaths;

  constructor(paths: RuntimePaths) {
    this.#paths = paths;
  }

  async prepareForPublication(releaseId: string): Promise<void> {
    const releaseDirectory = await this.#trustedReleaseDirectory(releaseId, true);
    if (!releaseDirectory) throw new Error("Release archive requires a safe release directory.");
    const archiveDirectory = path.join(releaseDirectory, ".archive");

    try {
      await lstat(archiveDirectory);
      await rm(archiveDirectory, { recursive: true, force: true });
    } catch (error) {
      if (!isMissing(error)) throw error;
    }

    if (!(await this.#trustedReleaseDirectory(releaseId, false))) {
      throw new Error("Release directory changed while preparing archive metadata.");
    }
    await mkdir(archiveDirectory);
    if (!(await this.#trustedArchivePaths(releaseId, false))) {
      throw new Error("Could not create a contained release archive directory.");
    }
  }

  async read(
    releaseId: string,
    expectedJobId?: string,
  ): Promise<ReleaseArchiveManifestV1 | undefined> {
    try {
      const contents = await this.#readTrustedFile(
        releaseId,
        "manifest.json",
        MAX_RELEASE_ARCHIVE_MANIFEST_BYTES,
      );
      if (!contents) return undefined;
      const parsed: unknown = JSON.parse(contents.toString("utf8"));
      const manifest = parseManifest(parsed, releaseId, expectedJobId);
      if (!manifest) this.#warnMalformed(releaseId);
      return manifest;
    } catch (error) {
      if (isMissing(error)) return undefined;
      this.#warnMalformed(releaseId);
      return undefined;
    }
  }

  async writeInitial(
    releaseId: string,
    metadata: InitialReleaseArchiveMetadata,
  ): Promise<ReleaseArchiveManifestV1> {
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
    if (!parseManifest(manifest, releaseId, metadata.jobId)) {
      throw new Error("Release archive manifest metadata is invalid.");
    }

    await this.#ensureArchiveDirectory(releaseId);
    await this.#writeJson(releaseId, manifest);
    return manifest;
  }

  async ensureLegacy(
    job: PublishedJob,
  ): Promise<ReleaseArchiveManifestV1 | undefined> {
    const existing = await this.read(job.releaseId, job.id);
    if (existing) return existing;
    if (!(await this.releaseExists(job.releaseId))) return undefined;
    return this.writeInitial(job.releaseId, {
      jobId: job.id,
      prompt: durableLegacyPrompt(job.prompt),
      title: fallbackGenerationTitle(job.prompt),
      category: "experiment",
      status: job.status,
      publishedAt: job.finishedAt || job.createdAt,
    });
  }

  async writeThumbnail(releaseId: string, jpeg: Buffer): Promise<void> {
    const manifest = await this.read(releaseId);
    if (!manifest) throw new Error(`No valid archive manifest exists for ${releaseId}.`);

    await this.#writeFile(releaseId, "thumbnail.jpg", jpeg);
    await this.#writeManifest(releaseId, {
      ...manifest,
      thumbnail: {
        state: "ready",
        updatedAt: new Date().toISOString(),
      },
    });
  }

  async markThumbnailFailed(releaseId: string, error: unknown): Promise<void> {
    const manifest = await this.read(releaseId);
    if (!manifest) throw new Error(`No valid archive manifest exists for ${releaseId}.`);

    await this.#writeManifest(releaseId, {
      ...manifest,
      thumbnail: {
        state: "failed",
        updatedAt: new Date().toISOString(),
        lastError: Array.from(String(error) || "Unknown thumbnail failure")
          .slice(0, MAX_ERROR_CHARACTERS)
          .join(""),
      },
    });
  }

  async readyThumbnailPath(
    releaseId: string,
    expectedJobId?: string,
  ): Promise<string | undefined> {
    const manifest = await this.read(releaseId, expectedJobId);
    if (manifest?.thumbnail.state !== "ready") return undefined;
    const trusted = await this.#trustedFilePath(releaseId, "thumbnail.jpg");
    return trusted?.target;
  }

  async readReadyThumbnail(
    releaseId: string,
    expectedJobId?: string,
  ): Promise<Buffer | undefined> {
    const manifest = await this.read(releaseId, expectedJobId);
    if (manifest?.thumbnail.state !== "ready") return undefined;
    return this.#readTrustedFile(releaseId, "thumbnail.jpg", MAX_THUMBNAIL_BYTES);
  }

  async releaseExists(releaseId: string): Promise<boolean> {
    return Boolean(await this.#trustedReleaseDirectory(releaseId, false));
  }

  async #trustedReleaseDirectory(
    releaseId: string,
    required: boolean,
  ): Promise<string | undefined> {
    if (!isReleaseId(releaseId)) {
      if (required) throw new Error("Release archive paths require a valid release ID.");
      return undefined;
    }

    try {
      const releasesDirectory = await realpath(this.#paths.releases);
      const releaseDirectory = path.join(this.#paths.releases, releaseId);
      const details = await lstat(releaseDirectory);
      if (!details.isDirectory() || details.isSymbolicLink()) return undefined;
      const resolvedRelease = await realpath(releaseDirectory);
      const expectedRelease = path.join(releasesDirectory, releaseId);
      return samePath(resolvedRelease, expectedRelease) ? releaseDirectory : undefined;
    } catch (error) {
      if (!required && isMissing(error)) return undefined;
      if (required) throw error;
      return undefined;
    }
  }

  async #trustedArchivePaths(
    releaseId: string,
    required: boolean,
  ): Promise<ArchivePaths | undefined> {
    const releaseDirectory = await this.#trustedReleaseDirectory(releaseId, required);
    if (!releaseDirectory) return undefined;
    const archiveDirectory = path.join(releaseDirectory, ".archive");

    try {
      const details = await lstat(archiveDirectory);
      if (!details.isDirectory() || details.isSymbolicLink()) return undefined;
      const resolvedReleaseDirectory = await realpath(releaseDirectory);
      const resolvedArchiveDirectory = await realpath(archiveDirectory);
      if (!samePath(
        resolvedArchiveDirectory,
        path.join(resolvedReleaseDirectory, ".archive"),
      )) return undefined;
      return {
        releaseId,
        releaseDirectory,
        archiveDirectory,
        manifestPath: path.join(archiveDirectory, "manifest.json"),
        thumbnailPath: path.join(archiveDirectory, "thumbnail.jpg"),
        resolvedArchiveDirectory,
      };
    } catch (error) {
      if (!required && isMissing(error)) return undefined;
      if (required) throw error;
      return undefined;
    }
  }

  async #ensureArchiveDirectory(releaseId: string): Promise<ArchivePaths> {
    const existing = await this.#trustedArchivePaths(releaseId, false);
    if (existing) return existing;

    const releaseDirectory = await this.#trustedReleaseDirectory(releaseId, true);
    if (!releaseDirectory) throw new Error("Release archive requires a safe release directory.");
    const archiveDirectory = path.join(releaseDirectory, ".archive");
    try {
      await mkdir(archiveDirectory);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    }
    const created = await this.#trustedArchivePaths(releaseId, false);
    if (!created) {
      throw new Error("Release archive directory is linked or outside its release.");
    }
    return created;
  }

  async #trustedFilePath(
    releaseId: string,
    fileName: "manifest.json" | "thumbnail.jpg",
  ): Promise<{ paths: ArchivePaths; target: string } | undefined> {
    const paths = await this.#trustedArchivePaths(releaseId, false);
    if (!paths) return undefined;
    const target = path.join(paths.archiveDirectory, fileName);
    try {
      const details = await lstat(target);
      if (!details.isFile() || details.isSymbolicLink()) return undefined;
      const resolvedTarget = await realpath(target);
      if (!samePath(resolvedTarget, path.join(paths.resolvedArchiveDirectory, fileName))) {
        return undefined;
      }
      return { paths, target };
    } catch {
      return undefined;
    }
  }

  async #readTrustedFile(
    releaseId: string,
    fileName: "manifest.json" | "thumbnail.jpg",
    maximumBytes: number,
  ): Promise<Buffer | undefined> {
    const trusted = await this.#trustedFilePath(releaseId, fileName);
    if (!trusted) return undefined;
    const handle = await open(trusted.target, constants.O_RDONLY | NO_FOLLOW);
    try {
      const afterOpen = await this.#trustedFilePath(releaseId, fileName);
      if (!afterOpen || !samePath(afterOpen.target, trusted.target)) return undefined;
      const details = await handle.stat();
      if (!details.isFile() || details.size > maximumBytes) return undefined;
      return await handle.readFile();
    } finally {
      await handle.close();
    }
  }

  async #writeManifest(
    releaseId: string,
    manifest: ReleaseArchiveManifestV1,
  ): Promise<void> {
    if (!parseManifest(manifest, releaseId, manifest.jobId)) {
      throw new Error("Release archive manifest metadata is invalid.");
    }
    await this.#writeJson(releaseId, manifest);
  }

  async #writeJson(
    releaseId: string,
    value: ReleaseArchiveManifestV1,
  ): Promise<void> {
    const serialized = `${JSON.stringify(value, null, 2)}\n`;
    if (Buffer.byteLength(serialized, "utf8") > MAX_RELEASE_ARCHIVE_MANIFEST_BYTES) {
      throw new Error("Release archive manifest exceeds its serialized byte limit.");
    }
    await this.#writeFile(
      releaseId,
      "manifest.json",
      serialized,
      "utf8",
    );
  }

  async #writeFile(
    releaseId: string,
    fileName: "manifest.json" | "thumbnail.jpg",
    contents: string | Buffer,
    encoding?: BufferEncoding,
  ): Promise<void> {
    const paths = await this.#ensureArchiveDirectory(releaseId);
    const target = path.join(paths.archiveDirectory, fileName);
    const temporary = `${target}.tmp-${process.pid}-${randomUUID()}`;
    let handle;
    try {
      handle = await open(
        temporary,
        constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | NO_FOLLOW,
        0o600,
      );
      if (!(await this.#trustedArchivePaths(releaseId, false))) {
        throw new Error("Release archive directory changed before write.");
      }
      await handle.writeFile(contents, encoding);
      await handle.sync();
      if (!(await this.#trustedArchivePaths(releaseId, false))) {
        throw new Error("Release archive directory changed during write.");
      }
      await handle.close();
      handle = undefined;
      await rename(temporary, target);
      if (!(await this.#trustedFilePath(releaseId, fileName))) {
        throw new Error("Release archive file escaped its release directory.");
      }
    } catch (error) {
      await handle?.close().catch(() => undefined);
      await rm(temporary, { force: true }).catch(() => undefined);
      throw error;
    }
  }

  #warnMalformed(releaseId: string): void {
    console.warn(`Ignoring malformed or unsafe release archive manifest for ${releaseId}.`);
  }
}
