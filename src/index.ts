import { EventEmitter } from "node:events";
import { createServer, type Server } from "node:http";
import process from "node:process";
import { MockAgent } from "./agent/mock-agent.js";
import { OpenRouterAgent } from "./agent/openrouter-agent.js";
import { cleanupStaleBuildContainers } from "./build/run-build.js";
import { loadConfig } from "./config.js";
import { createControlServer } from "./http/control-server.js";
import { createSiteServer } from "./http/site-server.js";
import { JobRunner } from "./queue/job-runner.js";
import { ReleaseCatalog } from "./releases/release-catalog.js";
import { ReleaseArchiveStore } from "./releases/release-archive-store.js";
import { Publisher } from "./releases/publisher.js";
import { PlaywrightThumbnailCapture } from "./releases/thumbnail-capture.js";
import { ThumbnailWorker } from "./releases/thumbnail-worker.js";
import { bootstrapRuntime } from "./runtime/bootstrap.js";
import { createRuntimePaths } from "./runtime/paths.js";
import { JobStore } from "./store/job-store.js";

function listen(server: Server, port: number): Promise<void> {
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "0.0.0.0", () => {
      server.off("error", reject);
      resolve();
    });
  });
}

async function close(server: Server): Promise<void> {
  return new Promise((resolve) => server.close(() => resolve()));
}

async function start(): Promise<void> {
  const config = loadConfig();
  if (config.buildRunner === "docker") {
    await cleanupStaleBuildContainers();
  }
  const paths = createRuntimePaths(config);
  await bootstrapRuntime(paths);

  const store = new JobStore(paths.stateFile);
  await store.load();
  const recovered = await store.recoverInterrupted();
  const events = new EventEmitter();
  const catalog = new ReleaseCatalog(paths);
  const archive = new ReleaseArchiveStore(paths);
  const thumbnails = new ThumbnailWorker({
    archive,
    capture: new PlaywrightThumbnailCapture({
      sitePort: config.sitePort,
      historyDomain: config.historyDomain,
    }),
    events,
  });
  const agent = config.mockAgent
    ? new MockAgent()
    : new OpenRouterAgent(config);
  const runner = new JobRunner({
    config,
    paths,
    store,
    agent,
    publisher: new Publisher(paths, catalog, {
      maxReleases: config.maxReleases,
      maxStorageBytes: config.maxReleaseStorageBytes,
    }, archive),
    thumbnails,
    events,
  });

  const controlServer = createServer(
    createControlServer({ config, store, runner, catalog, archive, events }),
  );
  const siteServer = createServer(createSiteServer(paths, {
    historyDomain: config.historyDomain,
    secureHistoryCookie: new URL(config.historySiteUrl).protocol === "https:",
  }));

  await Promise.all([
    listen(controlServer, config.controlPort),
    listen(siteServer, config.sitePort),
  ]);

  console.log(`Control plane: http://localhost:${config.controlPort}`);
  console.log(`Generated site: ${config.publicSiteUrl}`);
  console.log(`Agent: ${config.mockAgent ? "mock" : config.openRouterModel}`);
  if (recovered > 0) console.log(`Recovered ${recovered} interrupted job(s).`);

  runner.kick();
  void thumbnails.reconcile((await store.snapshot()).jobs).catch((error: unknown) => {
    console.warn("Could not reconcile generation thumbnails:", error);
  });

  let stopping = false;
  const stop = async (): Promise<void> => {
    if (stopping) return;
    stopping = true;
    await thumbnails.close();
    await Promise.all([close(controlServer), close(siteServer)]);
    process.exit(0);
  };
  process.on("SIGINT", () => void stop());
  process.on("SIGTERM", () => void stop());
}

void start().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
