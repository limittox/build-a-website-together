// @vitest-environment node

import { EventEmitter } from "node:events";
import { createServer, type Server } from "node:http";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { AppConfig } from "../../../src/config";
import { createControlServer } from "../../../src/http/control-server";
import { createSiteServer } from "../../../src/http/site-server";
import type { JobRunner } from "../../../src/queue/job-runner";
import { ReleaseArchiveStore } from "../../../src/releases/release-archive-store";
import { ReleaseCatalog } from "../../../src/releases/release-catalog";
import type { RuntimePaths } from "../../../src/runtime/paths";
import { JobStore } from "../../../src/store/job-store";
import type { PersistedState } from "../../../src/types";
import { MAX_DURABLE_PROMPT_CODE_POINTS } from "../../../src/shared/contracts";

const temporaryDirectories: string[] = [];

async function temporaryDirectory(): Promise<string> {
  const directory = await mkdtemp(path.join(os.tmpdir(), "history-api-"));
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

function testConfig(projectRoot: string): AppConfig {
  return {
    projectRoot,
    runtimeDir: projectRoot,
    controlPort: 0,
    sitePort: 0,
    publicSiteUrl: "http://live.localhost",
    openRouterModel: "test/model",
    mockAgent: true,
    maxPromptLength: 8_000,
    rateLimitMax: 10,
    rateLimitWindowMs: 60_000,
    agentMaxTurns: 24,
    buildTimeoutMs: 120_000,
    buildRunner: "local",
    buildDockerImage: "node:22-bookworm-slim",
    buildDockerCpus: 1,
    buildDockerMemory: "1536m",
    buildDockerPidsLimit: 256,
    buildWorkspaceSize: "1g",
    maxReleaseBytes: 100_000_000,
    maxReleases: 100,
    historySiteUrl: "http://history.localhost",
    historyDomain: "history.localhost",
    maxReleaseStorageBytes: 5_000_000_000,
    trustProxyHops: 0,
  };
}

async function listen(server: Server): Promise<number> {
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      server.off("error", reject);
      const address = server.address();
      if (typeof address === "object" && address) resolve(address.port);
      else reject(new Error("Could not allocate a test port."));
    });
  });
}

async function close(server: Server): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    server.close((error) => error ? reject(error) : resolve());
  });
}

async function linkDirectory(target: string, link: string): Promise<void> {
  await symlink(target, link, process.platform === "win32" ? "junction" : "dir");
}

afterEach(async () => {
  await Promise.all(temporaryDirectories.splice(0).map(
    (directory) => rm(directory, { recursive: true, force: true }),
  ));
});

describe("generation history API", () => {
  it("does not serve a linked release directory", async () => {
    const root = await temporaryDirectory();
    const outside = await temporaryDirectory();
    const paths = runtimePaths(root);
    await mkdir(paths.releases, { recursive: true });
    await writeFile(path.join(outside, "index.html"), "outside secret", "utf8");
    await linkDirectory(outside, path.join(paths.releases, "release-linked"));
    await writeFile(
      paths.currentReleaseFile,
      JSON.stringify({ releaseId: "release-linked" }),
      "utf8",
    );

    const archive = new ReleaseArchiveStore(paths);
    await expect(archive.releaseExists("release-linked")).resolves.toBe(false);
    await expect(archive.read("release-linked")).resolves.toBeUndefined();

    const server = createServer(createSiteServer(paths, {
      historyDomain: "history.localhost",
      secureHistoryCookie: false,
    }));
    const port = await listen(server);
    try {
      const origin = `http://127.0.0.1:${port}`;
      const response = await fetch(`${origin}/?release=release-linked`, {
        headers: { Host: "history.localhost" },
      });
      expect(response.status).toBe(404);
      expect(await response.text()).not.toContain("outside secret");
    } finally {
      await close(server);
    }
  });

  it("uses validated archive metadata and serves only ready thumbnails", async () => {
    const root = await temporaryDirectory();
    const paths = runtimePaths(root);
    const releaseId = "release-ready";
    const malformedReleaseId = "release-malformed";
    const missingReleaseId = "release-missing";
    const mismatchedReleaseId = "release-mismatched";
    const linkedArchiveReleaseId = "release-linked-archive";
    const prunedReleaseId = "release-pruned";
    await mkdir(paths.releases, { recursive: true });
    await Promise.all([
      releaseId,
      malformedReleaseId,
      missingReleaseId,
      mismatchedReleaseId,
      linkedArchiveReleaseId,
    ].map(
      (id) => mkdir(path.join(paths.releases, id), { recursive: true }),
    ));

    const state: PersistedState = {
      version: 2,
      currentReleaseId: releaseId,
      currentReleaseRevision: 4,
      jobs: [
        {
          id: "ready-job",
          prompt: "Build a chess board",
          status: "published",
          createdAt: "2026-07-22T00:00:00.000Z",
          finishedAt: "2026-07-22T00:01:00.000Z",
          releaseId,
          buildLog: "private build log",
        },
        {
          id: "malformed-job",
          prompt: "Make a gallery for foggy mountains",
          status: "published_error",
          createdAt: "2026-07-22T00:02:00.000Z",
          finishedAt: "2026-07-22T00:03:00.000Z",
          releaseId: malformedReleaseId,
        },
        {
          id: "missing-job",
          prompt: "Build a weather instrument panel",
          status: "published",
          createdAt: "2026-07-22T00:04:00.000Z",
          finishedAt: "2026-07-22T00:05:00.000Z",
          releaseId: missingReleaseId,
        },
        {
          id: "pruned-job",
          prompt: "Build an old secret release",
          status: "published",
          createdAt: "2026-07-22T00:06:00.000Z",
          finishedAt: "2026-07-22T00:07:00.000Z",
          releaseId: prunedReleaseId,
        },
        {
          id: "owning-job",
          prompt: "Build a durable identity card",
          status: "published",
          createdAt: "2026-07-22T00:08:00.000Z",
          finishedAt: "2026-07-22T00:09:00.000Z",
          releaseId: mismatchedReleaseId,
        },
        {
          id: "linked-archive-job",
          prompt: "Build a linked archive fallback",
          status: "published",
          createdAt: "2026-07-22T00:10:00.000Z",
          finishedAt: "2026-07-22T00:11:00.000Z",
          releaseId: linkedArchiveReleaseId,
        },
      ],
    };
    await writeFile(paths.stateFile, JSON.stringify(state), "utf8");
    await mkdir(path.join(paths.releases, malformedReleaseId, ".archive"), {
      recursive: true,
    });
    await writeFile(
      path.join(paths.releases, malformedReleaseId, ".archive", "manifest.json"),
      JSON.stringify({ title: "malformed manifest diagnostics", path: "/private/path" }),
      "utf8",
    );
    const outsideArchive = await temporaryDirectory();
    await writeFile(path.join(outsideArchive, "manifest.json"), JSON.stringify({
      schemaVersion: 1,
      releaseId: linkedArchiveReleaseId,
      jobId: "linked-archive-job",
      prompt: "Outside prompt",
      title: "Outside title",
      category: "art",
      status: "published",
      publishedAt: "2026-07-22T00:11:00.000Z",
      thumbnail: { state: "ready" },
    }), "utf8");
    await writeFile(path.join(outsideArchive, "thumbnail.jpg"), "outside jpeg", "utf8");
    await linkDirectory(
      outsideArchive,
      path.join(paths.releases, linkedArchiveReleaseId, ".archive"),
    );

    const store = new JobStore(paths.stateFile);
    await store.load();
    const archive = new ReleaseArchiveStore(paths);
    await archive.writeInitial(releaseId, {
      jobId: "ready-job",
      prompt: "Build a chess board",
      title: "Neon Chess",
      category: "game",
      status: "published",
      publishedAt: "2026-07-22T00:01:00.000Z",
    });
    await archive.writeThumbnail(releaseId, Buffer.from("jpeg"));
    await archive.writeInitial(mismatchedReleaseId, {
      jobId: "different-job",
      prompt: "Attacker prompt",
      title: "Imposter title",
      category: "art",
      status: "published",
      publishedAt: "2026-07-22T00:09:00.000Z",
    });
    await archive.writeThumbnail(mismatchedReleaseId, Buffer.from("outside jpeg"));

    const server = createServer(createControlServer({
      config: testConfig(root),
      store,
      runner: { isRunning: false, kick() {} } as JobRunner,
      catalog: new ReleaseCatalog(paths),
      archive,
      events: new EventEmitter(),
    }));
    const port = await listen(server);
    const origin = `http://127.0.0.1:${port}`;
    try {
      const historyResponse = await fetch(`${origin}/api/history`);
      expect(historyResponse.status).toBe(200);
      const payload = await historyResponse.json() as { items: Array<Record<string, unknown>> };
      const item = payload.items.find((candidate) => candidate.releaseId === releaseId);
      expect(item).toMatchObject({
        title: "Neon Chess",
        category: "game",
        thumbnailState: "ready",
        thumbnailUrl: `/api/history/${releaseId}/thumbnail`,
      });
      const thumbnailResponse = await fetch(`${origin}/api/history/${releaseId}/thumbnail`);
      expect(await thumbnailResponse.arrayBuffer()).toEqual(
        Uint8Array.from(Buffer.from("jpeg")).buffer,
      );
      expect(thumbnailResponse.headers.get("content-type")).toContain("image/jpeg");
      expect(thumbnailResponse.headers.get("cache-control")).toContain("immutable");

      const malformed = payload.items.find(
        (candidate) => candidate.releaseId === malformedReleaseId,
      );
      expect(malformed).toMatchObject({
        title: "Make a gallery for foggy mountains",
        category: "experiment",
        thumbnailState: "pending",
      });
      const missing = payload.items.find(
        (candidate) => candidate.releaseId === missingReleaseId,
      );
      expect(missing).toMatchObject({
        title: "Build a weather instrument panel",
        category: "experiment",
        thumbnailState: "pending",
      });
      const pruned = payload.items.find(
        (candidate) => candidate.releaseId === prunedReleaseId,
      );
      expect(pruned).toMatchObject({ available: false, thumbnailState: "unavailable" });
      const mismatched = payload.items.find(
        (candidate) => candidate.releaseId === mismatchedReleaseId,
      );
      expect(mismatched).toMatchObject({
        title: "Build a durable identity card",
        category: "experiment",
        thumbnailState: "pending",
      });
      expect(mismatched).not.toHaveProperty("thumbnailUrl");
      const linkedArchive = payload.items.find(
        (candidate) => candidate.releaseId === linkedArchiveReleaseId,
      );
      expect(linkedArchive).toMatchObject({
        title: "Build a linked archive fallback",
        category: "experiment",
        thumbnailState: "pending",
      });
      expect(payload.items.every((candidate) => (
        candidate.thumbnailState === "ready" || candidate.thumbnailUrl === undefined
      ))).toBe(true);
      expect(JSON.stringify(payload)).not.toContain("private build log");
      expect(JSON.stringify(payload)).not.toContain("malformed manifest diagnostics");
      expect(JSON.stringify(payload)).not.toContain("/private/path");

      const invalidResponse = await fetch(`${origin}/api/history/not_valid/thumbnail`);
      expect(invalidResponse.status).toBe(404);
      expect(invalidResponse.headers.get("cache-control")).toContain("no-store");

      const mismatchedThumbnail = await fetch(
        `${origin}/api/history/${mismatchedReleaseId}/thumbnail`,
      );
      expect(mismatchedThumbnail.status).toBe(404);
      const linkedArchiveThumbnail = await fetch(
        `${origin}/api/history/${linkedArchiveReleaseId}/thumbnail`,
      );
      expect(linkedArchiveThumbnail.status).toBe(404);
      expect(await linkedArchiveThumbnail.text()).not.toContain("outside jpeg");

      const exactPrompt = "🙂".repeat(MAX_DURABLE_PROMPT_CODE_POINTS);
      const accepted = await fetch(`${origin}/api/prompts`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ prompt: exactPrompt }),
      });
      expect(accepted.status).toBe(202);
      expect((await accepted.json() as { job: { prompt: string } }).job.prompt)
        .toBe(exactPrompt);

      const rejected = await fetch(`${origin}/api/prompts`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ prompt: `${exactPrompt}🙂` }),
      });
      expect(rejected.status).toBe(400);
      expect(await rejected.json()).toMatchObject({
        error: `Prompts can contain at most ${MAX_DURABLE_PROMPT_CODE_POINTS} characters.`,
      });
    } finally {
      await close(server);
    }
  });
});
