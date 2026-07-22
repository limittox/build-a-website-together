// @vitest-environment node

import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Publisher } from "../../../src/releases/publisher";
import {
  ReleaseArchiveStore,
  type InitialReleaseArchiveMetadata,
} from "../../../src/releases/release-archive-store";
import { ReleaseCatalog } from "../../../src/releases/release-catalog";
import type { RuntimePaths } from "../../../src/runtime/paths";
import type { Job } from "../../../src/types";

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
