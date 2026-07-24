// @vitest-environment node

import { EventEmitter } from "node:events";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ReleaseArchiveStore } from "../../../src/releases/release-archive-store";
import type { ThumbnailCapture } from "../../../src/releases/thumbnail-capture";
import { ThumbnailWorker } from "../../../src/releases/thumbnail-worker";
import type { RuntimePaths } from "../../../src/runtime/paths";
import type { Job } from "../../../src/types";

const temporaryDirectories: string[] = [];

async function temporaryDirectory(): Promise<string> {
  const directory = await mkdtemp(path.join(os.tmpdir(), "thumbnail-worker-"));
  temporaryDirectories.push(directory);
  return directory;
}

function runtimePaths(root: string): RuntimePaths {
  return {
    root,
    stateFile: path.join(root, "state.json"),
    currentReleaseFile: path.join(root, "current-release.json"),
    canonicalSource: path.join(root, "site-source"),
    workspaces: path.join(root, "workspaces"),
    releases: path.join(root, "releases"),
    seedSite: path.join(root, "seed-site"),
    seedRelease: path.join(root, "seed-release"),
  };
}

async function archiveWithReleases(...releaseIds: string[]): Promise<ReleaseArchiveStore> {
  const paths = runtimePaths(await temporaryDirectory());
  await Promise.all(releaseIds.map(async (releaseId) => {
    await mkdir(path.join(paths.releases, releaseId), { recursive: true });
  }));
  const archive = new ReleaseArchiveStore(paths);
  await Promise.all(releaseIds.map((releaseId) => archive.writeInitial(releaseId, {
    jobId: `job-${releaseId}`,
    prompt: `Prompt for ${releaseId}`,
    title: `Title for ${releaseId}`,
    category: "experiment",
    status: "published",
    publishedAt: "2026-07-23T00:00:00.000Z",
  })));
  return archive;
}

async function waitFor(
  condition: () => boolean,
  description: string,
  timeoutMs = 2_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!condition()) {
    if (Date.now() >= deadline) {
      throw new Error(`Timed out waiting for ${description}.`);
    }
    await new Promise<void>((resolve) => setTimeout(resolve, 10));
  }
}

class FakeCapture implements ThumbnailCapture {
  active = 0;
  maximumActive = 0;
  calls: string[] = [];
  closed = false;
  readonly #failures = new Set<string>();
  readonly #waitForCapture: Promise<void> | undefined;

  constructor(options: { failures?: string[]; waitForCapture?: Promise<void> } = {}) {
    this.#failures = new Set(options.failures);
    this.#waitForCapture = options.waitForCapture;
  }

  async capture(releaseId: string): Promise<Buffer> {
    this.calls.push(releaseId);
    this.active += 1;
    this.maximumActive = Math.max(this.maximumActive, this.active);
    try {
      await this.#waitForCapture;
      if (this.#failures.has(releaseId)) throw new Error(`capture ${releaseId} failed`);
      return Buffer.from(`jpeg-${releaseId}`);
    } finally {
      this.active -= 1;
    }
  }

  async close(): Promise<void> {
    this.closed = true;
  }
}

function publishedJob(releaseId: string): Job {
  return {
    id: `job-${releaseId}`,
    prompt: `Prompt for ${releaseId}`,
    status: "published",
    createdAt: "2026-07-23T00:00:00.000Z",
    finishedAt: "2026-07-23T00:01:00.000Z",
    releaseId,
  };
}

afterEach(async () => {
  await Promise.all(temporaryDirectories.splice(0).map(
    (directory) => rm(directory, { recursive: true, force: true }),
  ));
});

describe("ThumbnailWorker", () => {
  it("captures releases FIFO with one active capture and records failures", async () => {
    const archive = await archiveWithReleases(
      "release-one",
      "release-two",
      "release-three",
    );
    const capture = new FakeCapture({ failures: ["release-two"] });
    const events = new EventEmitter();
    let eventsEmitted = 0;
    events.on("state_changed", () => eventsEmitted += 1);
    const worker = new ThumbnailWorker({ archive, capture, events });

    worker.enqueue("release-one");
    worker.enqueue("release-two");
    worker.enqueue("release-three");
    await worker.idle();

    expect(capture.maximumActive).toBe(1);
    expect(await archive.read("release-one")).toMatchObject({
      thumbnail: { state: "ready" },
    });
    expect(await archive.read("release-two")).toMatchObject({
      thumbnail: { state: "failed" },
    });
    expect(eventsEmitted).toBe(3);
    await worker.close();
  });

  it("deduplicates queues and does not retry a failed release in one process", async () => {
    const archive = await archiveWithReleases("release-failure");
    const capture = new FakeCapture({ failures: ["release-failure"] });
    const worker = new ThumbnailWorker({
      archive,
      capture,
      events: new EventEmitter(),
    });

    worker.enqueue("release-failure");
    worker.enqueue("release-failure");
    worker.enqueue("../invalid");
    await worker.idle();
    worker.enqueue("release-failure");
    await worker.idle();

    expect(capture.calls).toEqual(["release-failure"]);
    expect(await archive.read("release-failure")).toMatchObject({
      thumbnail: { state: "failed" },
    });
    await worker.close();
  });

  it("materializes legacy releases without waiting for screenshots or retrying pruned releases", async () => {
    const root = await temporaryDirectory();
    const paths = runtimePaths(root);
    const legacyReleaseId = "legacy-release";
    await mkdir(path.join(paths.releases, legacyReleaseId), { recursive: true });
    const archive = new ReleaseArchiveStore(paths);
    let finishCapture: (() => void) | undefined;
    const capture = new FakeCapture({
      waitForCapture: new Promise<void>((resolve) => { finishCapture = resolve; }),
    });
    const worker = new ThumbnailWorker({
      archive,
      capture,
      events: new EventEmitter(),
    });

    await worker.reconcile([
      publishedJob(legacyReleaseId),
      publishedJob("release-pruned"),
      { ...publishedJob("release-queued"), status: "queued" },
    ]);

    expect(await archive.read(legacyReleaseId)).toMatchObject({
      thumbnail: { state: "pending" },
    });
    await waitFor(() => capture.calls.length === 1, "legacy capture to begin");
    expect(capture.calls).toEqual([legacyReleaseId]);
    finishCapture!();
    await worker.idle();
    expect(await archive.read(legacyReleaseId)).toMatchObject({
      thumbnail: { state: "ready" },
    });
    expect(await archive.read("release-pruned")).toBeUndefined();
    await worker.close();
  });

  it("waits for an in-flight item before closing the capture process", async () => {
    const archive = await archiveWithReleases("release-slow");
    let finishCapture: (() => void) | undefined;
    const capture = new FakeCapture({
      waitForCapture: new Promise<void>((resolve) => { finishCapture = resolve; }),
    });
    const worker = new ThumbnailWorker({
      archive,
      capture,
      events: new EventEmitter(),
    });

    worker.enqueue("release-slow");
    await waitFor(() => capture.calls.length === 1, "slow capture to begin");
    const closing = worker.close();
    await Promise.resolve();
    expect(capture.closed).toBe(false);
    finishCapture!();
    await closing;

    expect(capture.closed).toBe(true);
    expect(await archive.read("release-slow")).toMatchObject({
      thumbnail: { state: "ready" },
    });
  });
});
