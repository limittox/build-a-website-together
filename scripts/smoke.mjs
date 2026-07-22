import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import process from "node:process";

const projectRoot = process.cwd();
const runtimeDirectory = await mkdtemp(path.join(os.tmpdir(), "build-together-smoke-"));
const { runBuild } = await import("../dist/server/build/run-build.js");

async function verifyBuildSecretsAreScrubbed() {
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
  process.env.OPENROUTER_API_KEY = "must-not-reach-generated-builds";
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

await verifyBuildSecretsAreScrubbed();
console.log("✓ generated build processes do not inherit control-plane secrets");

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

const controlPort = await availablePort();
const sitePort = await availablePort();
const controlUrl = `http://127.0.0.1:${controlPort}`;
const siteUrl = `http://127.0.0.1:${sitePort}`;

let serverOutput = "";
const server = spawn(process.execPath, ["dist/server/index.js"], {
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

server.stdout.on("data", (chunk) => {
  serverOutput = `${serverOutput}${chunk}`.slice(-20_000);
});
server.stderr.on("data", (chunk) => {
  serverOutput = `${serverOutput}${chunk}`.slice(-20_000);
});

function wait(milliseconds) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

async function waitFor(description, operation, timeoutMs = 45_000) {
  const deadline = Date.now() + timeoutMs;
  let lastError;
  while (Date.now() < deadline) {
    if (server.exitCode !== null) {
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

async function stopServer() {
  if (server.exitCode !== null) return;
  server.kill("SIGTERM");
  await Promise.race([
    new Promise((resolve) => server.once("exit", resolve)),
    wait(5_000).then(() => server.kill("SIGKILL")),
  ]);
}

try {
  await waitFor("the control-plane health endpoint", async () => {
    const response = await fetch(`${controlUrl}/health`);
    return response.ok;
  });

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

  const controlResponse = await fetch(`${controlUrl}/`);
  assert.equal(controlResponse.status, 200);
  const controlHtml = await controlResponse.text();
  assert.match(controlHtml, /id="prompt-input"/);
  assert.match(controlHtml, /id="preview-banner"/);
  assert.match(controlHtml, /id="back-to-live"/);

  const repair = await submit("repair the broken site as a calm green reading room");
  const repairResult = await waitForJob(repair.job.id);
  assert.equal(repairResult.job.status, "published");
  assert.equal(
    await generatedJavaScriptContains("calm green reading room"),
    true,
  );
  console.log("✓ the permanent prompt plane survives and repairs a broken release");
  console.log("\nMVP smoke verification passed.");
} catch (error) {
  console.error(error);
  if (serverOutput) console.error(`\nServer output:\n${serverOutput}`);
  process.exitCode = 1;
} finally {
  await stopServer();
  await rm(runtimeDirectory, { recursive: true, force: true });
}
