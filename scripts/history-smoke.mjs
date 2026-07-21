import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { createServer, request as httpRequest } from "node:http";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

const runtimeDirectory = await mkdtemp(path.join(os.tmpdir(), "build-together-history-smoke-"));
const { createControlServer } = await import("../dist/http/control-server.js");
const { createSiteServer } = await import("../dist/http/site-server.js");
const { ReleaseCatalog } = await import("../dist/releases/release-catalog.js");
const { JobStore } = await import("../dist/store/job-store.js");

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
let controlServer;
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
  const config = {
    projectRoot: runtimeDirectory,
    publicSiteUrl: "http://live.localhost",
    maxPromptLength: 8_000,
    rateLimitMax: 3,
    rateLimitWindowMs: 60_000,
    historySiteUrl: "http://history.localhost",
    mockAgent: true,
  };
  controlServer = createServer(createControlServer({
    config,
    store,
    runner: { isRunning: false, kick() {} },
    catalog: new ReleaseCatalog(paths),
    events: new EventEmitter(),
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
  assert.equal(JSON.stringify(payload).includes("buildLog"), false);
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
  console.log("✓ live origin ignores archive selectors");

  const archiveResponse = await fetchWithHost(
    origin,
    "/?release=release-old",
    "history.localhost",
  );
  assert.equal(archiveResponse.status, 200);
  assert.match(await archiveResponse.text(), /old index/);
  const cookie = archiveResponse.headers["set-cookie"]
    ?.find((value) => value.startsWith("archive_release="));
  assert.ok(cookie, "Archive selection should set an archive_release cookie.");
  const cookieHeader = cookie.split(";", 1)[0];

  urlArchiveServer = createServer(createSiteServer(paths, {
    historyDomain: "127.0.0.1",
    secureHistoryCookie: false,
  }));
  const urlArchivePort = await listen(urlArchiveServer);
  const urlArchiveResponse = await fetch(
    `http://127.0.0.1:${urlArchivePort}/?release=release-old`,
  );
  assert.equal(urlArchiveResponse.status, 200);
  assert.match(await urlArchiveResponse.text(), /old index/);
  assert.match(
    urlArchiveResponse.headers.get("set-cookie") || "",
    /^archive_release=release-old;/,
  );

  const assetResponse = await fetchWithHost(
    origin,
    "/assets/app.js",
    "history.localhost",
    cookieHeader,
  );
  assert.equal(assetResponse.status, 200);
  assert.match(await assetResponse.text(), /old asset/);
  console.log("✓ archive selection pins index and root-relative assets");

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
  console.log("✓ invalid and expired archive selections return 404");
} finally {
  if (controlServer) await close(controlServer);
  if (urlArchiveServer) await close(urlArchiveServer);
  if (server) await close(server);
  await rm(runtimeDirectory, { recursive: true, force: true });
}
