import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { createServer, request as httpRequest } from "node:http";
import { mkdir, mkdtemp, readFile, rm, utimes, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

const runtimeDirectory = await mkdtemp(path.join(os.tmpdir(), "build-together-history-smoke-"));
const { createControlServer } = await import("../dist/server/http/control-server.js");
const { createSiteServer } = await import("../dist/server/http/site-server.js");
const { ReleaseArchiveStore } = await import("../dist/server/releases/release-archive-store.js");
const { ReleaseCatalog } = await import("../dist/server/releases/release-catalog.js");
const { Publisher } = await import("../dist/server/releases/publisher.js");
const { ThumbnailWorker } = await import("../dist/server/releases/thumbnail-worker.js");
const { JobStore } = await import("../dist/server/store/job-store.js");

async function writeRelease(releaseId, marker) {
  const releaseDirectory = path.join(runtimeDirectory, "releases", releaseId);
  await mkdir(path.join(releaseDirectory, "assets"), { recursive: true });
  await writeFile(
    path.join(releaseDirectory, "index.html"),
    `<!doctype html><h1>${marker} index</h1><script src="/assets/app.js"></script>`,
    "utf8",
  );
  await writeFile(path.join(releaseDirectory, "assets", "app.js"), `${marker} asset`, "utf8");
}

async function writeSizedRelease(releasesDirectory, releaseId, size, modifiedAt) {
  const releaseDirectory = path.join(releasesDirectory, releaseId);
  await mkdir(releaseDirectory, { recursive: true });
  await writeFile(path.join(releaseDirectory, "payload.bin"), Buffer.alloc(size));
  await utimes(releaseDirectory, modifiedAt, modifiedAt);
}

async function pruningFixture(name, releases) {
  const root = path.join(runtimeDirectory, name);
  const releasesDirectory = path.join(root, "releases");
  await mkdir(releasesDirectory, { recursive: true });
  for (const [index, [releaseId, size]] of releases.entries()) {
    await writeSizedRelease(
      releasesDirectory,
      releaseId,
      size,
      new Date(`2026-07-21T00:00:${String(index).padStart(2, "0")}.000Z`),
    );
  }
  return new ReleaseCatalog({ releases: releasesDirectory });
}

function listen(server) {
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      server.off("error", reject);
      const address = server.address();
      if (typeof address === "object" && address) resolve(address.port);
      else reject(new Error("Could not allocate a smoke-test port."));
    });
  });
}

function close(server) {
  return new Promise((resolve, reject) => {
    server.close((error) => error ? reject(error) : resolve());
  });
}

function deferred() {
  let resolve;
  const promise = new Promise((resolvePromise) => {
    resolve = resolvePromise;
  });
  return { promise, resolve };
}

async function assertNonCacheableThumbnail(origin, releaseId) {
  const response = await fetch(`${origin}/api/history/${encodeURIComponent(releaseId)}/thumbnail`);
  assert.equal(response.status, 404);
  assert.match(response.headers.get("cache-control") || "", /(^|,\s*)no-store(?:,|$)/i);
}

function fetchWithHost(origin, requestPath, host, cookie) {
  const url = new URL(requestPath, origin);
  return new Promise((resolve, reject) => {
    const request = httpRequest(url, {
      headers: {
        Host: host,
        ...(cookie ? { Cookie: cookie } : {}),
      },
    }, (response) => {
      let body = "";
      response.setEncoding("utf8");
      response.on("data", (chunk) => {
        body += chunk;
      });
      response.once("end", () => {
        resolve({
          status: response.statusCode,
          headers: response.headers,
          text: async () => body,
        });
      });
    });
    request.once("error", reject);
    request.end();
  });
}

let server;
let urlArchiveServer;
let raceArchiveServer;
let controlServer;
let thumbnails;
let releaseCapture;
try {
  await writeRelease("initial", "initial");
  await writeRelease("release-old", "old");
  await writeRelease("release-current", "current");
  await writeFile(
    path.join(runtimeDirectory, "current-release.json"),
    JSON.stringify({ releaseId: "release-current" }),
    "utf8",
  );

  const paths = {
    root: runtimeDirectory,
    stateFile: path.join(runtimeDirectory, "state.json"),
    currentReleaseFile: path.join(runtimeDirectory, "current-release.json"),
    canonicalSource: path.join(runtimeDirectory, "site-source"),
    workspaces: path.join(runtimeDirectory, "workspaces"),
    releases: path.join(runtimeDirectory, "releases"),
    seedSite: path.join(runtimeDirectory, "seed-site"),
    seedRelease: path.join(runtimeDirectory, "seed-release"),
  };

  await writeFile(paths.stateFile, JSON.stringify({
    version: 1,
    currentReleaseId: "release-current",
    jobs: [
      {
        id: "expired-job",
        prompt: "Expired published site",
        status: "published",
        createdAt: "2026-07-21T00:00:00.000Z",
        finishedAt: "2026-07-21T00:01:00.000Z",
        releaseId: "release-expired",
        buildLog: "do not expose this log",
      },
      {
        id: "retained-job",
        prompt: "Retained published site",
        status: "published",
        createdAt: "2026-07-21T00:02:00.000Z",
        finishedAt: "2026-07-21T00:03:00.000Z",
        releaseId: "release-current",
        buildLog: "do not expose this log either",
      },
      {
        id: "queued-job",
        prompt: "Queued site",
        status: "queued",
        createdAt: "2026-07-21T00:04:00.000Z",
      },
    ],
  }), "utf8");
  const store = new JobStore(paths.stateFile);
  await store.load();
  const migratedState = JSON.parse(await readFile(paths.stateFile, "utf8"));
  assert.equal(migratedState.version, 2);
  assert.equal(migratedState.currentReleaseRevision, 2);
  const reloadedStore = new JobStore(paths.stateFile);
  await reloadedStore.load();
  assert.equal((await reloadedStore.snapshot()).currentReleaseRevision, 2);
  const config = {
    projectRoot: runtimeDirectory,
    publicSiteUrl: "http://live.localhost",
    maxPromptLength: 8_000,
    rateLimitMax: 3,
    rateLimitWindowMs: 60_000,
    historySiteUrl: "http://history.localhost",
    mockAgent: true,
  };
  const catalog = new ReleaseCatalog(paths);
  const archive = new ReleaseArchiveStore(paths);
  const events = new EventEmitter();
  const captureStarted = deferred();
  releaseCapture = deferred();
  thumbnails = new ThumbnailWorker({
    archive,
    events,
    capture: {
      async capture(releaseId) {
        captureStarted.resolve(releaseId);
        await releaseCapture.promise;
        return Buffer.from([0xff, 0xd8, 0xff, 0xd9]);
      },
      async close() {},
    },
  });
  const publisher = new Publisher(paths, catalog, {
    maxReleases: 100,
    maxStorageBytes: 5_000_000_000,
  }, archive);
  controlServer = createServer(createControlServer({
    config,
    store,
    runner: { isRunning: false, kick() {} },
    catalog,
    archive,
    events,
  }));
  const controlPort = await listen(controlServer);
  const historyResponse = await fetch(`http://127.0.0.1:${controlPort}/api/history`);
  assert.equal(historyResponse.status, 200);
  const payload = await historyResponse.json();
  assert.equal(payload.items.length, 2);
  assert.equal(payload.items[0].available, true);
  assert.equal(payload.items[1].available, false);
  assert.equal(payload.items.some((item) => item.status === "queued"), false);
  assert.equal(payload.historySiteUrl, "http://history.localhost");
  assert.equal(payload.currentReleaseRevision, 2);
  assert.equal(JSON.stringify(payload).includes("buildLog"), false);
  for (const item of payload.items) {
    assert.equal(typeof item.title, "string");
    assert.ok(item.title.length > 0);
    assert.ok(["game", "tool", "art", "website", "experiment"].includes(item.category));
    assert.ok(["pending", "ready", "failed", "unavailable"].includes(item.thumbnailState));
  }
  assert.equal(payload.items[0].thumbnailState, "pending");
  assert.equal(payload.items[1].thumbnailState, "unavailable");
  await assertNonCacheableThumbnail(`http://127.0.0.1:${controlPort}`, "release-current");
  await assertNonCacheableThumbnail(`http://127.0.0.1:${controlPort}`, "release-expired");
  const stateResponse = await fetch(`http://127.0.0.1:${controlPort}/api/state`);
  assert.equal(stateResponse.status, 200);
  const statePayload = await stateResponse.json();
  assert.equal(statePayload.currentReleaseRevision, payload.currentReleaseRevision);
  assert.equal(statePayload.version, 1);

  const originalQueuePosition = store.queuePosition;
  store.queuePosition = async () => undefined;
  try {
    const acceptedResponse = await fetch(`http://127.0.0.1:${controlPort}/api/prompts`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ prompt: "A prompt that leaves the queued set immediately" }),
    });
    assert.equal(acceptedResponse.status, 202);
    const acceptedPayload = await acceptedResponse.json();
    assert.equal(acceptedPayload.queuePosition, 1);
  } finally {
    store.queuePosition = originalQueuePosition;
  }

  const countCatalog = await pruningFixture("prune-count", [
    ["initial", 2],
    ["release-current-count", 2],
    ["release-oldest", 2],
    ["release-older", 2],
    ["release-newest", 2],
  ]);
  await countCatalog.prune("release-current-count", {
    maxReleases: 3,
    maxStorageBytes: 1_000,
  });
  assert.deepEqual(
    [...await countCatalog.availableIds()].sort(),
    ["initial", "release-current-count", "release-newest"],
  );

  const bytesCatalog = await pruningFixture("prune-bytes", [
    ["initial", 2],
    ["release-current-bytes", 2],
    ["release-older-bytes", 3],
    ["release-newest-bytes", 4],
  ]);
  await bytesCatalog.prune("release-current-bytes", {
    maxReleases: 10,
    maxStorageBytes: 8,
  });
  assert.deepEqual(
    [...await bytesCatalog.availableIds()].sort(),
    ["initial", "release-current-bytes", "release-newest-bytes"],
  );

  const protectedCatalog = await pruningFixture("prune-protected", [
    ["initial", 2],
    ["release-current-protected", 2],
    ["release-newest-unprotected", 1],
  ]);
  await protectedCatalog.prune("release-current-protected", {
    maxReleases: 1,
    maxStorageBytes: 1,
  });
  assert.deepEqual(
    [...await protectedCatalog.availableIds()].sort(),
    ["initial", "release-current-protected"],
  );
  console.log("✓ release pruning enforces count and bytes while protecting initial/current");
  console.log("✓ history API returns only published metadata and artifact availability");

  server = createServer(createSiteServer(paths, {
    historyDomain: "history.localhost",
    secureHistoryCookie: false,
  }));
  const port = await listen(server);
  const origin = `http://127.0.0.1:${port}`;

  const liveResponse = await fetchWithHost(
    origin,
    "/?release=release-old",
    "live.localhost",
  );
  assert.equal(liveResponse.status, 200);
  assert.match(await liveResponse.text(), /current index/);
  const liveArchiveFileResponse = await fetchWithHost(
    origin,
    "/.archive/manifest.json",
    "live.localhost",
  );
  assert.equal(liveArchiveFileResponse.status, 404);
  assert.doesNotMatch(await liveArchiveFileResponse.text(), /current index/);
  console.log("✓ live origin ignores archive selectors");

  const archiveResponse = await fetchWithHost(
    origin,
    "/?release=release-old",
    "history.localhost",
  );
  assert.equal(archiveResponse.status, 200);
  assert.match(await archiveResponse.text(), /old index/);
  const cookie = archiveResponse.headers["set-cookie"]
    ?.find((value) => value.startsWith("archive_release_dev="));
  assert.ok(cookie, "Archive selection should set a development archive cookie.");
  const cookieHeader = cookie.split(";", 1)[0];
  const historyArchiveFileResponse = await fetchWithHost(
    origin,
    "/.archive/manifest.json",
    "history.localhost",
    cookieHeader,
  );
  assert.equal(historyArchiveFileResponse.status, 404);
  assert.doesNotMatch(await historyArchiveFileResponse.text(), /old index/);
  console.log("✓ generated origins deny reserved archive files");

  urlArchiveServer = createServer(createSiteServer(paths, {
    historyDomain: "127.0.0.1",
    secureHistoryCookie: true,
  }));
  const urlArchivePort = await listen(urlArchiveServer);
  const urlArchiveResponse = await fetch(
    `http://127.0.0.1:${urlArchivePort}/?release=release-old`,
  );
  assert.equal(urlArchiveResponse.status, 200);
  assert.match(await urlArchiveResponse.text(), /old index/);
  assert.match(
    urlArchiveResponse.headers.get("set-cookie") || "",
    /^__Host-archive_release=release-old; Path=\/; HttpOnly; SameSite=Lax; Secure$/,
  );
  assert.doesNotMatch(urlArchiveResponse.headers.get("set-cookie") || "", /Domain=/i);
  console.log("✓ production selection uses a host-only __Host- cookie");

  const assetResponse = await fetchWithHost(
    origin,
    "/assets/app.js",
    "history.localhost",
    cookieHeader,
  );
  assert.equal(assetResponse.status, 200);
  assert.match(await assetResponse.text(), /old asset/);

  const conflictingAssetResponse = await fetchWithHost(
    origin,
    "/assets/app.js?release=release-current",
    "history.localhost",
    cookieHeader,
  );
  assert.equal(conflictingAssetResponse.status, 200);
  assert.match(await conflictingAssetResponse.text(), /old asset/);
  assert.equal(conflictingAssetResponse.headers["set-cookie"], undefined);

  const duplicateCookieResponse = await fetchWithHost(
    origin,
    "/assets/app.js",
    "history.localhost",
    `${cookieHeader}; archive_release_dev=release-current`,
  );
  assert.equal(duplicateCookieResponse.status, 404);
  assert.match(
    duplicateCookieResponse.headers["set-cookie"]?.[0] || "",
    /^archive_release_dev=;.*Max-Age=0/,
  );
  console.log("✓ asset queries cannot repin selection and duplicate cookies are rejected");
  console.log("✓ archive selection pins index and root-relative assets");

  const publicationWorkspace = path.join(runtimeDirectory, "publication-workspace");
  const publicationOutput = path.join(runtimeDirectory, "publication-output");
  await mkdir(publicationWorkspace, { recursive: true });
  await writeFile(path.join(publicationWorkspace, "source.txt"), "published source", "utf8");
  await mkdir(publicationOutput, { recursive: true });
  await writeFile(
    path.join(publicationOutput, "index.html"),
    "<!doctype html><h1>published before thumbnail</h1>",
    "utf8",
  );
  const thumbnailJob = await store.enqueue("Publish before the screenshot becomes ready");
  await store.updateJob(thumbnailJob.id, {
    status: "running",
    startedAt: "2026-07-21T00:05:00.000Z",
  });
  const publishedAt = "2026-07-21T00:06:00.000Z";
  const publication = await publisher.publish(thumbnailJob.id, publicationWorkspace, {
    ok: true,
    log: "published for thumbnail smoke coverage",
    outputDirectory: publicationOutput,
  }, {
    prompt: thumbnailJob.prompt,
    title: "Published before preview",
    category: "tool",
    publishedAt,
  });
  await store.recordPublication(thumbnailJob.id, {
    releaseId: publication.releaseId,
    publishedError: publication.publishedError,
    finishedAt: publishedAt,
    summary: "Published before its preview capture completed.",
    buildLog: "published for thumbnail smoke coverage",
  });
  events.emit("state_changed");
  thumbnails.enqueue(publication.releaseId);
  assert.equal(await captureStarted.promise, publication.releaseId);

  const liveBeforeThumbnail = await fetchWithHost(origin, "/", "live.localhost");
  assert.equal(liveBeforeThumbnail.status, 200);
  assert.match(await liveBeforeThumbnail.text(), /published before thumbnail/);

  const pendingHistoryResponse = await fetch(`http://127.0.0.1:${controlPort}/api/history`);
  assert.equal(pendingHistoryResponse.status, 200);
  const pendingHistory = await pendingHistoryResponse.json();
  const pendingItem = pendingHistory.items.find((item) => item.releaseId === publication.releaseId);
  assert.ok(pendingItem);
  assert.equal(pendingItem.title, "Published before preview");
  assert.equal(pendingItem.category, "tool");
  assert.equal(pendingItem.thumbnailState, "pending");
  await assertNonCacheableThumbnail(`http://127.0.0.1:${controlPort}`, publication.releaseId);

  const thumbnailStateChanged = deferred();
  events.once("state_changed", thumbnailStateChanged.resolve);
  releaseCapture.resolve();
  await thumbnailStateChanged.promise;
  await thumbnails.idle();

  const readyHistoryResponse = await fetch(`http://127.0.0.1:${controlPort}/api/history`);
  assert.equal(readyHistoryResponse.status, 200);
  const readyHistory = await readyHistoryResponse.json();
  const readyItem = readyHistory.items.find((item) => item.releaseId === publication.releaseId);
  assert.ok(readyItem);
  assert.equal(readyItem.thumbnailState, "ready");
  assert.equal(
    readyItem.thumbnailUrl,
    `/api/history/${encodeURIComponent(publication.releaseId)}/thumbnail`,
  );
  const readyThumbnail = await fetch(
    `http://127.0.0.1:${controlPort}${readyItem.thumbnailUrl}`,
  );
  assert.equal(readyThumbnail.status, 200);
  assert.equal(readyThumbnail.headers.get("content-type"), "image/jpeg");
  assert.equal(readyThumbnail.headers.get("x-content-type-options"), "nosniff");
  assert.match(
    readyThumbnail.headers.get("cache-control") || "",
    /public.*max-age=31536000.*immutable/i,
  );
  assert.deepEqual(
    Buffer.from(await readyThumbnail.arrayBuffer()),
    Buffer.from([0xff, 0xd8, 0xff, 0xd9]),
  );
  console.log("✓ publication is live before a controlled thumbnail capture becomes ready");
  console.log("✓ history metadata and thumbnail HTTP contracts cover ready and unavailable states");

  const invalidResponse = await fetchWithHost(
    origin,
    "/?release=../../outside",
    "history.localhost",
  );
  assert.equal(invalidResponse.status, 404);

  await rm(path.join(runtimeDirectory, "releases", "release-old"), {
    recursive: true,
    force: true,
  });
  const expiredResponse = await fetchWithHost(
    origin,
    "/",
    "history.localhost",
    cookieHeader,
  );
  assert.equal(expiredResponse.status, 404);
  assert.match(expiredResponse.headers["set-cookie"]?.[0] || "", /Max-Age=0/);

  await mkdir(path.join(runtimeDirectory, "releases", "release-partial"), {
    recursive: true,
  });
  const partialResponse = await fetchWithHost(
    origin,
    "/missing-route",
    "history.localhost",
    "archive_release_dev=release-partial",
  );
  assert.equal(partialResponse.status, 404);
  assert.match(partialResponse.headers["set-cookie"]?.[0] || "", /Max-Age=0/);
  assert.match(await partialResponse.text(), /Archive unavailable/);

  await writeRelease("release-race", "race");
  raceArchiveServer = createServer(createSiteServer(paths, {
    historyDomain: "history.localhost",
    secureHistoryCookie: false,
    beforeSendFile: async (target) => {
      if (target.endsWith(path.join("assets", "app.js"))) await rm(target);
    },
  }));
  const racePort = await listen(raceArchiveServer);
  const raceResponse = await fetchWithHost(
    `http://127.0.0.1:${racePort}`,
    "/assets/app.js",
    "history.localhost",
    "archive_release_dev=release-race",
  );
  assert.equal(raceResponse.status, 404);
  assert.match(raceResponse.headers["set-cookie"]?.[0] || "", /Max-Age=0/);
  assert.match(await raceResponse.text(), /Archive unavailable/);
  console.log("✓ partial deletion and send races expire the archive selection cleanly");
  console.log("✓ invalid and expired archive selections return 404");
} finally {
  releaseCapture?.resolve();
  if (thumbnails) await thumbnails.close();
  if (controlServer) await close(controlServer);
  if (urlArchiveServer) await close(urlArchiveServer);
  if (raceArchiveServer) await close(raceArchiveServer);
  if (server) await close(server);
  await rm(runtimeDirectory, { recursive: true, force: true });
}
