import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import { chromium } from "@playwright/test";
import dotenv from "dotenv";
import { build as viteBuild } from "vite";
import {
  createClientCanaryPlugin,
  scanBuildDirectory,
  spawnManagedProcess,
  terminateProcessTree,
  verifyContaminatedBuildRecovery,
} from "./smoke-helpers.mjs";

dotenv.config({ quiet: true });

const projectRoot = process.cwd();
const generatedBuildCanary = "must-not-reach-generated-builds";
const clientBuildCanaryName = "VITE_SMOKE_CLIENT_BUILD_CANARY";

async function verifyBuildSecretsAreScrubbed(runtimeDirectory, runBuild) {
  const workspace = path.join(runtimeDirectory, "secret-probe");
  await mkdir(workspace, { recursive: true });
  await writeFile(
    path.join(workspace, "package.json"),
    `${JSON.stringify({
      private: true,
      type: "module",
      scripts: { build: "node build.mjs" },
    }, null, 2)}\n`,
    "utf8",
  );
  await writeFile(
    path.join(workspace, "build.mjs"),
    `import { mkdir, writeFile } from "node:fs/promises";
await mkdir("dist", { recursive: true });
await writeFile("dist/index.html", process.env.OPENROUTER_API_KEY || "absent");
`,
    "utf8",
  );

  const previous = process.env.OPENROUTER_API_KEY;
  process.env.OPENROUTER_API_KEY = generatedBuildCanary;
  try {
    const result = await runBuild(workspace, 30_000);
    assert.equal(result.ok, true, result.log);
    assert.ok(result.outputDirectory);
    assert.equal(
      await readFile(path.join(result.outputDirectory, "index.html"), "utf8"),
      "absent",
    );
  } finally {
    if (previous === undefined) delete process.env.OPENROUTER_API_KEY;
    else process.env.OPENROUTER_API_KEY = previous;
  }
}

async function availablePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address ? address.port : undefined;
      server.close((error) => {
        if (error) reject(error);
        else if (port) resolve(port);
        else reject(new Error("Could not allocate a smoke-test port."));
      });
    });
  });
}

let runtimeDirectory;
let controlUrl;
let siteUrl;
let serverOutput = "";
let browser;
let server;
let serverStarted = false;
let serverLaunchError;

function wait(milliseconds) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

async function waitFor(description, operation, timeoutMs = 45_000) {
  const deadline = Date.now() + timeoutMs;
  let lastError;
  while (Date.now() < deadline) {
    if (serverLaunchError) {
      throw new Error(`Server failed to start while waiting for ${description}.\n${serverOutput}`);
    }
    if (server && hasExited(server)) {
      throw new Error(`Server exited while waiting for ${description}.\n${serverOutput}`);
    }
    try {
      const result = await operation();
      if (result) return result;
    } catch (error) {
      lastError = error;
    }
    await wait(200);
  }
  throw new Error(
    `Timed out waiting for ${description}.${lastError ? `\n${lastError}` : ""}\n${serverOutput}`,
  );
}

async function json(url, options) {
  const response = await fetch(url, options);
  const payload = await response.json();
  if (!response.ok) {
    throw new Error(`${response.status} ${JSON.stringify(payload)}`);
  }
  return payload;
}

async function submit(prompt) {
  return json(`${controlUrl}/api/prompts`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ prompt }),
  });
}

async function waitForJob(id) {
  return waitFor(`job ${id}`, async () => {
    const state = await json(`${controlUrl}/api/state`);
    const job = state.jobs.find((candidate) => candidate.id === id);
    return job && ["published", "published_error"].includes(job.status)
      ? { job, state }
      : undefined;
  }, 90_000);
}

async function generatedJavaScriptContains(expected) {
  const indexResponse = await fetch(`${siteUrl}/`);
  assert.equal(indexResponse.status, 200);
  const html = await indexResponse.text();
  const scriptMatch = html.match(/<script[^>]+src="([^"]+\.js)"/i);
  if (!scriptMatch?.[1]) return false;
  const scriptResponse = await fetch(new URL(scriptMatch[1], siteUrl));
  const source = await scriptResponse.text();
  return source.includes(expected);
}

async function verifyClientSecretsAreAbsent() {
  const clientRoot = path.join(projectRoot, "dist", "client");
  const clientBuildCanaryValue = `smoke-client-${randomUUID()}`;
  const forbidden = [
    { label: "control-plane secret name", value: "OPENROUTER_API_KEY" },
    { label: "generated-build canary", value: generatedBuildCanary },
    { label: "client-build canary name", value: clientBuildCanaryName },
    { label: "client-build canary value", value: clientBuildCanaryValue },
  ];
  const configuredSecret = process.env.OPENROUTER_API_KEY?.trim();
  if (configuredSecret) {
    forbidden.push({ label: "configured control-plane secret value", value: configuredSecret });
  }

  const previousCanary = process.env[clientBuildCanaryName];
  process.env[clientBuildCanaryName] = clientBuildCanaryValue;
  try {
    await verifyContaminatedBuildRecovery({
      buildContaminated: () => viteBuild({
        configFile: path.join(projectRoot, "client", "vite.config.ts"),
        logLevel: "warn",
        plugins: [createClientCanaryPlugin(clientBuildCanaryName)],
      }),
      assertContaminated: () => assert.rejects(
        scanBuildDirectory(clientRoot, forbidden),
        /client-build canary/,
        "The client-build canary must prove that built artifact scanning is active.",
      ),
      buildClean: () => viteBuild({
        configFile: path.join(projectRoot, "client", "vite.config.ts"),
        logLevel: "warn",
      }),
      verifyClean: () => scanBuildDirectory(clientRoot, forbidden),
      removeOutput: () => rm(clientRoot, { recursive: true, force: true }),
    });
  } finally {
    if (previousCanary === undefined) delete process.env[clientBuildCanaryName];
    else process.env[clientBuildCanaryName] = previousCanary;
  }
}

function hasExited(child) {
  return child.exitCode !== null || child.signalCode !== null;
}

async function stopServer() {
  const child = server;
  if (!child) return;
  await terminateProcessTree(child);
}

try {
  runtimeDirectory = await mkdtemp(path.join(os.tmpdir(), "build-together-smoke-"));
  const { runBuild } = await import("../dist/server/build/run-build.js");
  await verifyBuildSecretsAreScrubbed(runtimeDirectory, runBuild);
  console.log("✓ generated build processes do not inherit control-plane secrets");

  const controlPort = await availablePort();
  const sitePort = await availablePort();
  controlUrl = `http://127.0.0.1:${controlPort}`;
  siteUrl = `http://127.0.0.1:${sitePort}`;
  server = spawnManagedProcess(process.execPath, ["dist/server/index.js"], {
    cwd: projectRoot,
    env: {
      ...process.env,
      MOCK_AGENT: "true",
      CONTROL_PORT: String(controlPort),
      SITE_PORT: String(sitePort),
      PUBLIC_SITE_URL: siteUrl,
      RUNTIME_DIR: runtimeDirectory,
      RATE_LIMIT_MAX: "20",
      RATE_LIMIT_WINDOW_MS: "60000",
    },
    windowsHide: true,
    stdio: ["ignore", "pipe", "pipe"],
  });
  server.on("spawn", () => {
    serverStarted = true;
  });
  server.on("error", (error) => {
    if (!serverStarted) serverLaunchError = error;
    serverOutput = `${serverOutput}${error.stack || error}\n`.slice(-20_000);
  });
  server.stdout.on("data", (chunk) => {
    serverOutput = `${serverOutput}${chunk}`.slice(-20_000);
  });
  server.stderr.on("data", (chunk) => {
    serverOutput = `${serverOutput}${chunk}`.slice(-20_000);
  });

  await waitFor("the control-plane health endpoint", async () => {
    const response = await fetch(`${controlUrl}/health`);
    return response.ok;
  });

  const controlHtmlResponse = await fetch(`${controlUrl}/`);
  assert.equal(controlHtmlResponse.status, 200);
  assert.match(
    controlHtmlResponse.headers.get("cache-control") || "",
    /(^|,\s*)max-age=0(?:,|$)/i,
  );
  assert.ok(controlHtmlResponse.headers.get("etag"));
  const controlHtml = await controlHtmlResponse.text();
  assert.match(controlHtml, /<div id="root"><\/div>/);
  const assetPaths = [...controlHtml.matchAll(/(?:src|href)="([^"]*\/assets\/[^"]+)"/g)]
    .map((match) => match[1]);
  assert.ok(assetPaths.length > 0, "The Vite shell should reference built assets.");
  for (const assetPath of assetPaths) {
    const assetUrl = new URL(assetPath, controlUrl);
    assert.equal(
      assetUrl.origin,
      new URL(controlUrl).origin,
      `The shell entry asset ${assetUrl.href} must share the control-server origin.`,
    );
    const asset = await fetch(assetUrl);
    assert.equal(asset.status, 200);
    assert.match(
      asset.headers.get("cache-control") || "",
      /(^|,\s*)max-age=0(?:,|$)/i,
    );
    assert.ok(asset.headers.get("etag"));
  }
  await verifyClientSecretsAreAbsent();
  console.log("\u2713 fresh client builds are recursively scanned for secret material and symlinks");

  const first = await submit("make the page a quiet lunar archive");
  const second = await submit("replace it with a bright citrus weather station");
  const firstResult = await waitForJob(first.job.id);
  const secondResult = await waitForJob(second.job.id);

  assert.equal(firstResult.job.status, "published");
  assert.equal(secondResult.job.status, "published");
  assert.ok(firstResult.job.startedAt);
  assert.ok(firstResult.job.finishedAt);
  assert.ok(secondResult.job.startedAt);
  assert.ok(
    new Date(firstResult.job.finishedAt).getTime() <=
      new Date(secondResult.job.startedAt).getTime(),
    "The second job started before the first job finished.",
  );
  assert.equal(
    await generatedJavaScriptContains("bright citrus weather station"),
    true,
  );
  console.log("✓ FIFO jobs publish strictly one at a time");
  console.log("✓ successful releases become live automatically");

  const broken = await submit("[break] publish a deliberately invalid build");
  const brokenResult = await waitForJob(broken.job.id);
  assert.equal(brokenResult.job.status, "published_error");
  const brokenResponse = await fetch(`${siteUrl}/`);
  const brokenHtml = await brokenResponse.text();
  assert.match(brokenHtml, /The site is broken/);
  assert.match(brokenHtml, /build error|Unexpected|expected/i);
  console.log("✓ failed builds publish a readable error release");

  const repair = await submit("repair the broken site as a calm green reading room");
  const repairResult = await waitForJob(repair.job.id);
  assert.equal(repairResult.job.status, "published");
  assert.equal(
    await generatedJavaScriptContains("calm green reading room"),
    true,
  );
  console.log("✓ the permanent prompt plane survives and repairs a broken release");

  browser = await chromium.launch({ headless: true });
  const page = await browser.newPage();
  await page.route("https://fonts.googleapis.com/**", (route) => route.abort());
  await page.route("https://fonts.gstatic.com/**", (route) => route.abort());
  await page.goto(controlUrl, { waitUntil: "domcontentloaded" });
  await page.getByLabel("Describe the next change").fill("paint a browser smoke garden");
  await page.getByRole("button", { name: "Build it" }).click();
  const acceptedUiJob = await waitFor("the browser-submitted job to be accepted", async () => {
    const nextState = await json(`${controlUrl}/api/state`);
    return nextState.jobs.find(
      (job) => job.prompt === "paint a browser smoke garden",
    );
  });
  const queuedJob = await submit("queue a companion smoke observatory");
  const liveJobs = await waitFor("the browser-submitted job to build ahead of its companion", async () => {
    const nextState = await json(`${controlUrl}/api/state`);
    const uiJob = nextState.jobs.find(
      (job) => job.id === acceptedUiJob.id,
    );
    const companion = nextState.jobs.find(
      (job) => job.id === queuedJob.job.id,
    );
    return uiJob?.status === "running" && companion?.status === "queued"
      ? { uiJob, companion }
      : undefined;
  });
  const uiJob = liveJobs.uiJob;
  const archiveToggle = page.getByRole("button", { name: /Archive/ });
  await archiveToggle.click();
  const workspace = page.getByRole("dialog", { name: "Explore generations" });
  const heading = workspace.getByRole("heading", { name: "Explore generations" });
  assert.equal(
    await heading.evaluate((element) => element === document.activeElement),
    true,
    "Opening the archive should focus its heading.",
  );
  const buildingCard = workspace.locator(
    `button[data-entry-kind="activity"][data-job-id="${uiJob.id}"]`,
  );
  const queuedCard = workspace.locator(
    `button[data-entry-kind="activity"][data-job-id="${queuedJob.job.id}"]`,
  );
  await buildingCard.waitFor();
  await queuedCard.waitFor();
  assert.equal(await buildingCard.locator(".generation-badge").textContent(), "Building");
  assert.equal(await queuedCard.locator(".generation-badge").textContent(), "Queued #1");
  await buildingCard.click();
  assert.equal(
    await workspace.getByText("Building", { exact: true }).count(),
    1,
    "Building details should expose the active build status.",
  );
  assert.equal(
    await workspace.getByText("Not published yet", { exact: true }).count(),
    1,
    "Building details should explain that the generation is not yet available.",
  );
  assert.equal(
    await workspace.locator(".generation-prompt").textContent(),
    "paint a browser smoke garden",
    "Building details should retain the submitted prompt.",
  );
  assert.equal(
    await workspace.getByRole("button", { name: "View generation" }).count(),
    0,
    "An unfinished build must not expose a generation preview action.",
  );
  const allGenerationsButton = workspace.getByRole("button", { name: "All generations" });
  assert.equal(
    await allGenerationsButton.count(),
    1,
    "Details should expose one persistent All generations action.",
  );
  assert.equal(
    await allGenerationsButton.isVisible(),
    true,
    "The All generations action should be visible in the archive header.",
  );
  assert.equal(
    await workspace.getByRole("button", { name: "Back to gallery" }).count(),
    0,
    "Details should not render the former buried return action.",
  );
  await allGenerationsButton.click();
  await workspace.waitFor();
  assert.equal(
    await buildingCard.evaluate((button) => button === document.activeElement),
    true,
    "Returning to the grid should restore the source generation card focus.",
  );
  await workspace.getByRole("button", { name: "Close archive" }).click();
  await workspace.waitFor({ state: "detached" });
  assert.equal(
    await archiveToggle.evaluate((button) => button === document.activeElement),
    true,
    "Close archive should restore the archive toggle focus.",
  );
  await archiveToggle.click();
  await workspace.waitFor();
  await page.keyboard.press("Escape");
  await workspace.waitFor({ state: "detached" });
  assert.equal(
    await archiveToggle.evaluate((button) => button === document.activeElement),
    true,
    "Escape should restore the archive toggle focus.",
  );
  const uiResult = await waitForJob(uiJob.id);
  const queuedResult = await waitForJob(queuedJob.job.id);
  assert.equal(uiResult.job.status, "published");
  assert.equal(queuedResult.job.status, "published");
  assert.ok(uiResult.job.releaseId);
  assert.ok(queuedResult.job.releaseId);
  await archiveToggle.click();
  await workspace.waitFor();
  const frame = page.getByTitle("The shared generated website");
  const expectedNewestLiveFrameUrl = new URL(siteUrl);
  expectedNewestLiveFrameUrl.searchParams.set("release", queuedResult.job.releaseId);
  await waitFor("the browser SSE update to show the companion release live", async () =>
    await frame.getAttribute("src") === expectedNewestLiveFrameUrl.toString());
  const newestLiveFrameUrl = await frame.getAttribute("src");
  assert.ok(newestLiveFrameUrl);
  const publishedUiCard = workspace.locator(
    `button[data-entry-kind="release"][data-job-id="${uiJob.id}"]`,
  );
  await publishedUiCard.waitFor();
  assert.equal(
    await workspace.locator(
      `button[data-entry-kind="activity"][data-job-id="${uiJob.id}"]`,
    ).count(),
    0,
    "The activity card should disappear after its release is published.",
  );
  const selectedArchiveReleaseId = await publishedUiCard.getAttribute("data-release-id");
  assert.ok(selectedArchiveReleaseId);
  await publishedUiCard.click();
  assert.equal(
    await workspace
      .locator(".generation-details-facts")
      .getByText("Working", { exact: true })
      .count(),
    1,
    "The published replacement should open normal release details.",
  );
  assert.equal(
    await frame.getAttribute("src"),
    newestLiveFrameUrl,
    "Opening generation details must not switch the live iframe.",
  );
  await workspace.getByRole("button", { name: "View generation" }).click();
  const backToLiveButton = page.getByRole("button", { name: "Back to live" });
  await backToLiveButton.waitFor();
  const historyFrameUrl = await frame.getAttribute("src");
  assert.ok(historyFrameUrl);
  assert.equal(new URL(historyFrameUrl).hostname, "history.localhost");
  assert.notEqual(historyFrameUrl, newestLiveFrameUrl);
  assert.equal(new URL(historyFrameUrl).searchParams.get("release"), selectedArchiveReleaseId);
  assert.equal(await page.getByLabel("Describe the next change").isDisabled(), true);
  const newer = await submit("publish a newer release while the archive preview remains pinned");
  const newerResult = await waitForJob(newer.job.id);
  assert.equal(newerResult.job.status, "published");
  assert.ok(newerResult.job.releaseId);
  const newerLiveFrameUrl = new URL(siteUrl);
  newerLiveFrameUrl.searchParams.set("release", newerResult.job.releaseId);
  await archiveToggle.click();
  await workspace.waitFor();
  const newerPublishedCard = workspace.locator(
    `button.generation-card[data-release-id="${newerResult.job.releaseId}"]`,
  );
  await waitFor("the browser SSE update to refresh the archive", async () =>
    await newerPublishedCard.count() === 1);
  assert.equal(
    await frame.getAttribute("src"),
    historyFrameUrl,
    "A live SSE publication must not replace the pinned archive iframe.",
  );
  await workspace.getByRole("button", { name: "Close archive" }).click();
  await workspace.waitFor({ state: "detached" });
  await backToLiveButton.click();
  assert.equal(await page.getByLabel("Describe the next change").isEnabled(), true);
  await waitFor("the newest live release after leaving archive preview", async () =>
    await frame.getAttribute("src") === newerLiveFrameUrl.toString());
  await archiveToggle.click();
  await workspace.waitFor();
  const workingCards = workspace.locator("button.generation-card");
  const generationSearch = workspace.getByLabel("Search generations");
  await generationSearch.fill(`smoke-generation-miss-${randomUUID()}`);
  assert.equal(
    await workingCards.count(),
    0,
    "A nonmatching generation search should return no cards.",
  );
  await generationSearch.fill("calm green reading room");
  assert.equal(
    await workingCards.count(),
    1,
    "The repair prompt search should return exactly one working generation.",
  );
  assert.equal(
    await workingCards.first().getAttribute("data-release-id"),
    repairResult.job.releaseId,
    "The prompt search should return the intended repair generation.",
  );
  await generationSearch.fill("");
  await workspace.getByLabel("Failed").check();
  const failedCards = workspace.locator("button.generation-card");
  assert.equal(await failedCards.count(), 1, "The Failed filter should show the failed release.");
  await generationSearch.fill("deliberately invalid");
  assert.equal(await failedCards.count(), 1, "Search should match the failed generation prompt.");
  await workspace.getByRole("button", { name: "Close archive" }).click();
  await workspace.waitFor({ state: "detached" });
  await page.setViewportSize({ width: 390, height: 844 });
  const mobileWorkspace = page.getByRole("dialog", { name: "Explore generations" });
  await archiveToggle.click();
  await mobileWorkspace.waitFor();
  await mobileWorkspace.getByLabel("Search generations").fill("");
  await mobileWorkspace.getByLabel("Working").check();
  await mobileWorkspace.getByRole("button", { name: "All" }).click();
  const mobileCard = mobileWorkspace.locator(
    `button[data-entry-kind="release"][data-release-id="${repairResult.job.releaseId}"]`,
  );
  assert.equal(await mobileCard.count(), 1);
  await mobileCard.click();
  const mobileAllGenerations = mobileWorkspace.getByRole("button", {
    name: "All generations",
  });
  assert.equal(
    await mobileAllGenerations.isVisible(),
    true,
    "The All generations action should remain visible at 390px.",
  );
  await mobileAllGenerations.click();
  assert.equal(await mobileCard.isVisible(), true);
  await mobileWorkspace.getByRole("button", { name: "Close archive" }).click();
  await mobileWorkspace.waitFor({ state: "detached" });
  const mobileSubmitButton = page.getByRole("button", { name: "Build it", exact: true });
  assert.equal(
    await mobileSubmitButton.count(),
    1,
    "The compact submit button should keep its accessible name at 390px.",
  );
  assert.equal(await mobileSubmitButton.isVisible(), true);
  await page.close();
  console.log("✓ the production React UI shows live builds, explores details before viewing, and returns live");
  console.log("\nMVP smoke verification passed.");
} catch (error) {
  console.error(error);
  if (serverOutput) console.error(`\nServer output:\n${serverOutput}`);
  process.exitCode = 1;
} finally {
  try {
    if (browser) await browser.close();
  } finally {
    try {
      await stopServer();
    } finally {
      if (runtimeDirectory) {
        await rm(runtimeDirectory, { recursive: true, force: true });
      }
    }
  }
}
