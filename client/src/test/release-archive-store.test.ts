// @vitest-environment node

import {
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Publisher } from "../../../src/releases/publisher";
import {
  ReleaseArchiveStore,
  MAX_RELEASE_ARCHIVE_MANIFEST_BYTES,
  type InitialReleaseArchiveMetadata,
} from "../../../src/releases/release-archive-store";
import { ReleaseCatalog } from "../../../src/releases/release-catalog";
import type { RuntimePaths } from "../../../src/runtime/paths";
import type { Job } from "../../../src/types";
import { MAX_DURABLE_PROMPT_CODE_POINTS } from "../../../src/shared/contracts";

const temporaryDirectories: string[] = [];
const metadata: InitialReleaseArchiveMetadata = {
  jobId: "job-archive",
  prompt: "Build a small collaborative drawing tool",
  title: "Collaborative drawing tool",
  category: "tool",
  status: "published",
  publishedAt: "2026-07-22T00:04:00.000Z",
};

async function temporaryDirectory(name: string): Promise<string> {
  const directory = await mkdtemp(path.join(os.tmpdir(), name));
  temporaryDirectories.push(directory);
  return directory;
}

function runtimePaths(directory: string): RuntimePaths {
  return {
    root: directory,
    stateFile: path.join(directory, "state.json"),
    currentReleaseFile: path.join(directory, "current-release.json"),
    canonicalSource: path.join(directory, "site-source"),
    workspaces: path.join(directory, "workspaces"),
    releases: path.join(directory, "releases"),
    seedSite: path.join(directory, "seed-site"),
    seedRelease: path.join(directory, "seed-release"),
  };
}

async function storeForRelease(releaseId = "release-archive"): Promise<{
  paths: RuntimePaths;
  store: ReleaseArchiveStore;
  releaseId: string;
}> {
  const directory = await temporaryDirectory("release-archive-store-");
  const paths = runtimePaths(directory);
  await mkdir(path.join(paths.releases, releaseId), { recursive: true });
  return { paths, store: new ReleaseArchiveStore(paths), releaseId };
}

async function linkDirectory(target: string, link: string): Promise<void> {
  await symlink(target, link, process.platform === "win32" ? "junction" : "dir");
}

afterEach(async () => {
  await Promise.all(temporaryDirectories.splice(0).map(
    (directory) => rm(directory, { recursive: true, force: true }),
  ));
});

describe("ReleaseArchiveStore", () => {
  it("round-trips every initial manifest field", async () => {
    const { paths, store, releaseId } = await storeForRelease();

    const written = await store.writeInitial(releaseId, metadata);

    expect(written).toEqual({
      schemaVersion: 1,
      releaseId,
      ...metadata,
      thumbnail: { state: "pending" },
    });
    expect(await store.read(releaseId)).toEqual(written);
  });

  it("counts title bounds by Unicode code points", async () => {
    const { store, releaseId } = await storeForRelease();
    const titleAtLimit = "🙂".repeat(80);

    await expect(store.writeInitial(releaseId, {
      ...metadata,
      title: titleAtLimit,
    })).resolves.toMatchObject({ title: titleAtLimit });
    await expect(store.writeInitial(releaseId, {
      ...metadata,
      title: "🙂".repeat(81),
    })).rejects.toThrow("manifest metadata is invalid");
  });

  it("uses the exported durable Unicode prompt boundary", async () => {
    const { store, releaseId } = await storeForRelease();
    const atLimit = "🙂".repeat(MAX_DURABLE_PROMPT_CODE_POINTS);

    await expect(store.writeInitial(releaseId, {
      ...metadata,
      prompt: atLimit,
    })).resolves.toMatchObject({ prompt: atLimit });
    await expect(store.writeInitial(releaseId, {
      ...metadata,
      prompt: `${atLimit}🙂`,
    })).rejects.toThrow("manifest metadata is invalid");
  });

  it("keeps worst-case escaped prompts readable through ready and failed states", async () => {
    const { paths, store, releaseId } = await storeForRelease();
    const controlPrompt = "\u0000".repeat(MAX_DURABLE_PROMPT_CODE_POINTS);
    const manifestPath = path.join(
      paths.releases,
      releaseId,
      ".archive",
      "manifest.json",
    );

    await store.writeInitial(releaseId, { ...metadata, prompt: controlPrompt });
    expect((await stat(manifestPath)).size).toBeLessThanOrEqual(
      MAX_RELEASE_ARCHIVE_MANIFEST_BYTES,
    );
    expect((await store.read(releaseId))?.prompt).toBe(controlPrompt);

    await store.writeThumbnail(releaseId, Buffer.from("worst-case jpeg"));
    expect(await store.read(releaseId)).toMatchObject({
      prompt: controlPrompt,
      thumbnail: { state: "ready" },
    });
    expect(await store.readReadyThumbnail(releaseId)).toEqual(
      Buffer.from("worst-case jpeg"),
    );
    expect((await stat(manifestPath)).size).toBeLessThanOrEqual(
      MAX_RELEASE_ARCHIVE_MANIFEST_BYTES,
    );

    const failedReleaseId = "release-control-failed";
    await mkdir(path.join(paths.releases, failedReleaseId));
    await store.writeInitial(failedReleaseId, {
      ...metadata,
      prompt: controlPrompt,
    });
    await store.markThumbnailFailed(
      failedReleaseId,
      "\u0000".repeat(1_000),
    );
    expect(await store.read(failedReleaseId)).toMatchObject({
      prompt: controlPrompt,
      thumbnail: {
        state: "failed",
        lastError: "\u0000".repeat(1_000),
      },
    });
    expect((await stat(path.join(
      paths.releases,
      failedReleaseId,
      ".archive",
      "manifest.json",
    ))).size).toBeLessThanOrEqual(MAX_RELEASE_ARCHIVE_MANIFEST_BYTES);
  });

  it("rejects a manifest file above the serialized byte ceiling", async () => {
    const { paths, store, releaseId } = await storeForRelease();
    await store.writeInitial(releaseId, metadata);
    await writeFile(
      path.join(paths.releases, releaseId, ".archive", "manifest.json"),
      Buffer.alloc(MAX_RELEASE_ARCHIVE_MANIFEST_BYTES + 1, 0x20),
    );

    await expect(store.read(releaseId)).resolves.toBeUndefined();
  });

  it("does not select a release if initial manifest persistence fails", async () => {
    const directory = await temporaryDirectory("publisher-manifest-failure-");
    const paths = runtimePaths(directory);
    const workspace = path.join(directory, "workspace");
    await mkdir(paths.releases, { recursive: true });
    await mkdir(workspace, { recursive: true });
    await writeFile(path.join(workspace, "source.txt"), "source", "utf8");
    const archive = new ReleaseArchiveStore(paths);
    vi.spyOn(archive, "writeInitial").mockRejectedValueOnce(
      new Error("manifest persistence failed"),
    );
    const publisher = new Publisher(
      paths,
      new ReleaseCatalog(paths),
      { maxReleases: 100, maxStorageBytes: 100_000 },
      archive,
    );

    await expect(publisher.publish("job-manifest", workspace, {
      ok: false,
      log: "build failed",
    }, metadata)).rejects.toThrow("manifest persistence failed");

    await expect(readFile(paths.currentReleaseFile, "utf8")).rejects.toMatchObject({
      code: "ENOENT",
    });
  });

  it("returns undefined for corrupt manifests without throwing", async () => {
    const { paths, store, releaseId } = await storeForRelease();
    const manifestPath = path.join(
      paths.releases,
      releaseId,
      ".archive",
      "manifest.json",
    );
    await mkdir(path.dirname(manifestPath), { recursive: true });
    await writeFile(manifestPath, "not JSON", "utf8");

    await expect(store.read(releaseId)).resolves.toBeUndefined();
  });

  it("materializes legacy published jobs from their prompt", async () => {
    const { store, releaseId } = await storeForRelease();
    const job: Job & { releaseId: string; status: "published" } = {
      id: "legacy-job",
      prompt: "Make an interactive constellation atlas for night walks",
      status: "published",
      createdAt: "2026-07-22T00:00:00.000Z",
      finishedAt: "2026-07-22T00:03:00.000Z",
      releaseId,
    };

    const manifest = await store.ensureLegacy(job);

    expect(manifest).toMatchObject({
      jobId: job.id,
      prompt: job.prompt,
      title: "Make an interactive constellation atlas for",
      category: "experiment",
      status: "published",
      publishedAt: job.finishedAt,
      thumbnail: { state: "pending" },
    });
  });

  it("bounds oversized legacy prompts and repairs mismatched manifest identity", async () => {
    const { store, releaseId } = await storeForRelease();
    await store.writeInitial(releaseId, {
      ...metadata,
      jobId: "wrong-job",
      title: "Imposter metadata",
    });
    const prompt = "🙂".repeat(MAX_DURABLE_PROMPT_CODE_POINTS + 1);
    const job: Job & { releaseId: string; status: "published" } = {
      id: "owning-job",
      prompt,
      status: "published",
      createdAt: "2026-07-22T00:00:00.000Z",
      releaseId,
    };

    const manifest = await store.ensureLegacy(job);

    expect(manifest).toMatchObject({
      jobId: job.id,
      prompt: "🙂".repeat(MAX_DURABLE_PROMPT_CODE_POINTS),
      title: expect.not.stringContaining("Imposter"),
    });
    expect(await store.read(releaseId, job.id)).toEqual(manifest);
  });

  it("rejects linked archive directories and linked archive files", async () => {
    const { paths, store, releaseId } = await storeForRelease();
    const outside = await temporaryDirectory("release-archive-outside-");
    await writeFile(path.join(outside, "manifest.json"), "outside manifest", "utf8");
    await linkDirectory(outside, path.join(paths.releases, releaseId, ".archive"));

    await expect(store.writeInitial(releaseId, metadata)).rejects.toThrow(
      "linked or outside",
    );
    await expect(store.read(releaseId)).resolves.toBeUndefined();
    expect(await readFile(path.join(outside, "manifest.json"), "utf8"))
      .toBe("outside manifest");

    await rm(path.join(paths.releases, releaseId, ".archive"), {
      recursive: true,
      force: true,
    });
    await store.writeInitial(releaseId, metadata);
    if (process.platform !== "win32") {
      const manifestPath = path.join(paths.releases, releaseId, ".archive", "manifest.json");
      await rm(manifestPath);
      await symlink(path.join(outside, "manifest.json"), manifestPath, "file");
      await expect(store.read(releaseId)).resolves.toBeUndefined();
    }
  });

  it("replaces a generated linked reserved entry before publication writes", async () => {
    const directory = await temporaryDirectory("publisher-linked-archive-");
    const paths = runtimePaths(directory);
    const workspace = path.join(directory, "workspace");
    const output = path.join(directory, "output");
    const outside = await temporaryDirectory("publisher-linked-outside-");
    await mkdir(paths.releases, { recursive: true });
    await mkdir(workspace, { recursive: true });
    await mkdir(output, { recursive: true });
    await writeFile(path.join(workspace, "source.txt"), "source", "utf8");
    await writeFile(path.join(output, "index.html"), "published", "utf8");
    await writeFile(path.join(outside, "sentinel.txt"), "unchanged", "utf8");
    await linkDirectory(outside, path.join(output, ".archive"));
    const archive = new ReleaseArchiveStore(paths);
    const publisher = new Publisher(
      paths,
      new ReleaseCatalog(paths),
      { maxReleases: 100, maxStorageBytes: 100_000 },
      archive,
    );

    const publication = await publisher.publish("linked-output", workspace, {
      ok: true,
      log: "ok",
      outputDirectory: output,
    }, metadata);

    const reserved = path.join(paths.releases, publication.releaseId, ".archive");
    expect((await lstat(reserved)).isSymbolicLink()).toBe(false);
    expect(await archive.read(publication.releaseId, "linked-output")).toBeDefined();
    expect(await readFile(path.join(outside, "sentinel.txt"), "utf8")).toBe("unchanged");
    await expect(readFile(path.join(outside, "manifest.json"), "utf8"))
      .rejects.toMatchObject({ code: "ENOENT" });
  });

  it("writes ready thumbnails atomically after the manifest exists", async () => {
    const { paths, store, releaseId } = await storeForRelease();
    await store.writeInitial(releaseId, metadata);

    await store.writeThumbnail(releaseId, Buffer.from("jpeg"));

    const thumbnailPath = await store.readyThumbnailPath(releaseId);
    expect(thumbnailPath).toBe(path.join(
      paths.releases,
      releaseId,
      ".archive",
      "thumbnail.jpg",
    ));
    expect(await readFile(thumbnailPath!, "utf8")).toBe("jpeg");
    expect(await store.read(releaseId)).toMatchObject({
      thumbnail: { state: "ready" },
    });
  });

  it("changes only thumbnail diagnostics when thumbnail work fails", async () => {
    const { store, releaseId } = await storeForRelease();
    const initial = await store.writeInitial(releaseId, metadata);

    await store.markThumbnailFailed(releaseId, "x".repeat(1_100));

    expect(await store.read(releaseId)).toEqual({
      ...initial,
      thumbnail: {
        state: "failed",
        updatedAt: expect.any(String),
        lastError: "x".repeat(1_000),
      },
    });
  });

  it("rejects invalid release IDs before deriving archive paths", async () => {
    const { store } = await storeForRelease();

    await expect(store.writeInitial("../escape", metadata)).rejects.toThrow(
      "valid release ID",
    );
    await expect(store.readyThumbnailPath("../escape")).resolves.toBeUndefined();
  });
});
