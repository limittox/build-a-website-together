// @vitest-environment node

import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

const { renameCalls } = vi.hoisted(() => ({
  renameCalls: [] as Array<[string, string]>,
}));

vi.mock("node:fs/promises", async (importOriginal) => {
  const original = await importOriginal<typeof import("node:fs/promises")>();
  return {
    ...original,
    rename: async (...args: Parameters<typeof original.rename>) => {
      renameCalls.push([String(args[0]), String(args[1])]);
      return original.rename(...args);
    },
  };
});

import { Publisher } from "../../../src/releases/publisher";
import { ReleaseArchiveStore } from "../../../src/releases/release-archive-store";
import { ReleaseCatalog } from "../../../src/releases/release-catalog";
import { JobStore } from "../../../src/store/job-store";
import type { Job, PersistedState } from "../../../src/types";

const temporaryDirectories: string[] = [];

async function temporaryDirectory(name: string): Promise<string> {
  const directory = await mkdtemp(path.join(os.tmpdir(), name));
  temporaryDirectories.push(directory);
  return directory;
}

async function writeState(
  stateFile: string,
  state: PersistedState | {
    version: 1;
    currentReleaseId: string;
    lastBuildError?: string;
    jobs: Job[];
  },
): Promise<void> {
  await writeFile(stateFile, `${JSON.stringify(state, null, 2)}\n`, "utf8");
}

function job(
  id: string,
  status: Job["status"],
  overrides: Partial<Job> = {},
): Job {
  return {
    id,
    prompt: `Prompt for ${id}`,
    status,
    createdAt: "2026-07-22T00:00:00.000Z",
    ...overrides,
  };
}

afterEach(async () => {
  await Promise.all(temporaryDirectories.splice(0).map(
    (directory) => rm(directory, { recursive: true, force: true }),
  ));
});

describe("JobStore durable release revisions", () => {
  it("migrates complete and interrupted v1 publication state without losing revision", async () => {
    const completeDirectory = await temporaryDirectory("job-store-v1-complete-");
    const completeFile = path.join(completeDirectory, "state.json");
    await writeState(completeFile, {
      version: 1,
      currentReleaseId: "release-current",
      jobs: [
        job("job-failed", "published_error"),
        job("job-old", "published", { releaseId: "release-old" }),
        job("job-current", "published", { releaseId: "release-current" }),
        job("job-queued", "queued"),
      ],
    });

    const complete = new JobStore(completeFile);
    await complete.load();
    expect(await complete.snapshot()).toMatchObject({
      version: 2,
      currentReleaseId: "release-current",
      currentReleaseRevision: 3,
    });
    expect(JSON.parse(await readFile(completeFile, "utf8"))).toMatchObject({
      version: 2,
      currentReleaseRevision: 3,
    });

    const interruptedDirectory = await temporaryDirectory("job-store-v1-interrupted-");
    const interruptedFile = path.join(interruptedDirectory, "state.json");
    await writeState(interruptedFile, {
      version: 1,
      currentReleaseId: "job-current-legacy-release",
      jobs: [
        job("job-old", "published", { releaseId: "release-old" }),
        job("job-current", "running", {
          startedAt: "2026-07-22T00:01:00.000Z",
        }),
      ],
    });

    const interrupted = new JobStore(interruptedFile);
    await interrupted.load();
    expect(await interrupted.snapshot()).toMatchObject({
      version: 2,
      currentReleaseId: "job-current-legacy-release",
      currentReleaseRevision: 2,
    });
    expect(await interrupted.recoverInterrupted()).toBe(1);
    expect(await interrupted.snapshot()).toMatchObject({
      currentReleaseRevision: 2,
      jobs: [expect.anything(), expect.objectContaining({ status: "queued" })],
    });
  });

  it("records release selection, revision, job metadata, and build error in one mutation", async () => {
    const directory = await temporaryDirectory("job-store-publication-");
    const stateFile = path.join(directory, "state.json");
    await writeState(stateFile, {
      version: 2,
      currentReleaseId: "release-old",
      currentReleaseRevision: 7,
      jobs: [
        job("job-old", "published", { releaseId: "release-old" }),
        job("job-new", "running", {
          startedAt: "2026-07-22T00:01:00.000Z",
        }),
      ],
    });
    const store = new JobStore(stateFile);
    await store.load();

    await store.recordPublication("job-new", {
      releaseId: "release-new",
      publishedError: true,
      finishedAt: "2026-07-22T00:02:00.000Z",
      summary: "The broken release is still live.",
      buildLog: "build failed",
      model: "test/model",
    });

    const expected = {
      version: 2,
      currentReleaseId: "release-new",
      currentReleaseRevision: 8,
      lastBuildError: "build failed",
      jobs: [
        expect.anything(),
        expect.objectContaining({
          id: "job-new",
          status: "published_error",
          releaseId: "release-new",
          finishedAt: "2026-07-22T00:02:00.000Z",
          summary: "The broken release is still live.",
          buildLog: "build failed",
          model: "test/model",
        }),
      ],
    };
    expect(await store.snapshot()).toMatchObject(expected);
    expect(JSON.parse(await readFile(stateFile, "utf8"))).toMatchObject(expected);

    const reloaded = new JobStore(stateFile);
    await reloaded.load();
    expect(await reloaded.snapshot()).toMatchObject(expected);
  });

  it("rolls back a failed persistence attempt, then recovers and republishes monotonically", async () => {
    const directory = await temporaryDirectory("job-store-crash-");
    const stateFile = path.join(directory, "state.json");
    await writeState(stateFile, {
      version: 2,
      currentReleaseId: "release-old",
      currentReleaseRevision: 4,
      jobs: [job("job-recover", "running", {
        startedAt: "2026-07-22T00:01:00.000Z",
      })],
    });
    const store = new JobStore(stateFile);
    await store.load();
    await mkdir(`${stateFile}.tmp`);

    await expect(store.recordPublication("job-recover", {
      releaseId: "release-abandoned",
      publishedError: false,
      finishedAt: "2026-07-22T00:02:00.000Z",
      summary: "Should not become durable.",
      buildLog: "ok",
    })).rejects.toBeTruthy();
    expect(await store.snapshot()).toMatchObject({
      currentReleaseId: "release-old",
      currentReleaseRevision: 4,
      jobs: [expect.objectContaining({ status: "running" })],
    });

    const afterCrash = new JobStore(stateFile);
    await afterCrash.load();
    await expect(afterCrash.recoverInterrupted()).rejects.toBeTruthy();
    await rm(`${stateFile}.tmp`, { recursive: true, force: true });
    expect(await afterCrash.recoverInterrupted()).toBe(1);
    expect(await afterCrash.snapshot()).toMatchObject({
      currentReleaseId: "release-old",
      currentReleaseRevision: 4,
      jobs: [expect.objectContaining({ status: "queued" })],
    });

    await afterCrash.updateJob("job-recover", {
      status: "running",
      startedAt: "2026-07-22T00:03:00.000Z",
    });
    await afterCrash.recordPublication("job-recover", {
      releaseId: "release-republished",
      publishedError: false,
      finishedAt: "2026-07-22T00:04:00.000Z",
      summary: "Recovered publication.",
      buildLog: "ok",
    });

    const finalReload = new JobStore(stateFile);
    await finalReload.load();
    expect(await finalReload.snapshot()).toMatchObject({
      currentReleaseId: "release-republished",
      currentReleaseRevision: 5,
      jobs: [expect.objectContaining({
        status: "published",
        releaseId: "release-republished",
      })],
    });
    expect(await finalReload.recoverInterrupted()).toBe(0);
  });

  it("uses collision-resistant release IDs when a recovered job publishes again", async () => {
    renameCalls.splice(0);
    const directory = await temporaryDirectory("publisher-recovery-");
    const paths = {
      root: directory,
      stateFile: path.join(directory, "state.json"),
      currentReleaseFile: path.join(directory, "current-release.json"),
      canonicalSource: path.join(directory, "site-source"),
      workspaces: path.join(directory, "workspaces"),
      releases: path.join(directory, "releases"),
      seedSite: path.join(directory, "seed-site"),
      seedRelease: path.join(directory, "seed-release"),
    };
    const workspace = path.join(directory, "workspace");
    await mkdir(paths.releases, { recursive: true });
    await mkdir(workspace, { recursive: true });
    await writeFile(path.join(workspace, "source.txt"), "source", "utf8");
    const publisher = new Publisher(
      paths,
      new ReleaseCatalog(paths),
      { maxReleases: 100, maxStorageBytes: 100_000 },
      new ReleaseArchiveStore(paths),
    );

    const first = await publisher.publish("same-job", workspace, {
      ok: false,
      log: "first attempt",
    }, {
      prompt: "Recovered publication",
      title: "Recovered publication",
      category: "experiment",
      publishedAt: "2026-07-22T00:04:00.000Z",
    });
    const second = await publisher.publish("same-job", workspace, {
      ok: false,
      log: "recovered attempt",
    }, {
      prompt: "Recovered publication",
      title: "Recovered publication",
      category: "experiment",
      publishedAt: "2026-07-22T00:04:00.000Z",
    });

    expect(first.releaseId).not.toBe(second.releaseId);
    const pointerTemporaryFiles = renameCalls
      .filter(([, target]) => target === paths.currentReleaseFile)
      .map(([source]) => source);
    expect(pointerTemporaryFiles).toHaveLength(2);
    expect(new Set(pointerTemporaryFiles).size).toBe(2);
    expect(pointerTemporaryFiles.every((source) => source.startsWith(
      `${paths.currentReleaseFile}.tmp-${process.pid}-`,
    ))).toBe(true);
    expect(JSON.parse(await readFile(paths.currentReleaseFile, "utf8")))
      .toEqual({ releaseId: second.releaseId });
    expect(await readFile(
      path.join(paths.releases, first.releaseId, "index.html"),
      "utf8",
    )).toContain("first attempt");
    expect(await readFile(
      path.join(paths.releases, second.releaseId, "index.html"),
      "utf8",
    )).toContain("recovered attempt");
  });
});
