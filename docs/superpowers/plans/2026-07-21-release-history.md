# Interactive Release History Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let visitors interactively preview retained generated websites from the History panel without changing the globally live release.

**Architecture:** Keep immutable releases on the existing generated-site server, add a host-restricted archive mode on `history.yathuarul.xyz`, and select one retained release through an archive-only session cookie so root-relative assets remain pinned to the same generation. A focused release catalog owns availability, disk accounting, and bounded pruning; the control plane exposes archive metadata and a preview mode that disables prompting until the visitor returns live.

**Tech Stack:** Node.js 22, TypeScript, Express 5, browser JavaScript/CSS, Docker Compose, Caddy, PowerShell deployment automation, Porkbun DNS.

## Global Constraints

- Historical browsing is view-only and must never update `current-release.json`, canonical source, queue state, or job state.
- `history.yathuarul.xyz` remains separate from `build.yathuarul.xyz` and `live.yathuarul.xyz`.
- Keep at most 100 release directories and 5,000,000,000 aggregate release bytes while always preserving `initial` and the current release.
- The live hostname must ignore archive query parameters and archive cookies.
- The archive selector must accept only the existing `^[a-zA-Z0-9-]+$` release ID format and a directory that currently exists.
- The prompt composer must be disabled while an archived release is displayed.
- Do not add restore, source snapshots, branches, accounts, screenshots, names, tags, or favorites.
- Preserve existing file-containment, symlink rejection, Docker isolation, FIFO, automatic publication, and failed-release behavior.
- Per the user's explicit instruction, do not invoke the Superpowers TDD skill or use a test-first loop; add focused regression verification immediately after each implementation unit.

## File Structure

- Create `src/releases/release-catalog.ts`: release ID validation, artifact discovery, byte accounting, availability, and pruning.
- Modify `src/releases/publisher.ts`: delegate retention to the release catalog.
- Modify `src/config.ts`: archive URL/domain and aggregate-retention settings.
- Modify `src/http/site-server.ts`: live versus archive release selection and archive cookie handling.
- Modify `src/http/control-server.ts`: `GET /api/history`.
- Modify `src/index.ts`: construct and inject the shared release catalog and archive settings.
- Modify `src/types.ts`: public history response types.
- Create `scripts/history-smoke.mjs`: isolated release-serving, history API, and pruning regression checks.
- Modify `scripts/smoke.mjs`: assert archive-preview control markup remains present.
- Modify `package.json`: add `smoke:history` and include it in the verification command.
- Modify `public/index.html`: generations panel labels and immutable preview banner.
- Modify `public/app.js`: history loading, preview state, and return-to-live behavior.
- Modify `public/styles.css`: interactive generation rows and preview banner.
- Modify `.env.example`, `deploy/env.production.example`, `deploy/compose.env.example`, `deploy/compose.yaml`, `deploy/Caddyfile`, and `scripts/deploy-vps.ps1`: configure and publish the archive hostname.
- Modify `README.md`: history operation, limits, DNS, and verification.

---

### Task 1: Configuration and release catalog

**Files:**
- Create: `src/releases/release-catalog.ts`
- Modify: `src/config.ts`
- Modify: `src/releases/publisher.ts`
- Modify: `src/index.ts`

**Interfaces:**
- Produces: `isReleaseId(value: string): boolean`.
- Produces: `ReleaseCatalog.list(): Promise<ReleaseArtifact[]>` sorted newest first.
- Produces: `ReleaseCatalog.availableIds(): Promise<Set<string>>`.
- Produces: `ReleaseCatalog.prune(currentReleaseId: string, limits: ReleaseRetentionLimits): Promise<void>`.
- Produces: `AppConfig.historySiteUrl`, `historyDomain`, and `maxReleaseStorageBytes`.
- Consumes: existing `RuntimePaths.releases` and `Publisher.publish()` lifecycle.

- [ ] **Step 1: Add archive and retention configuration**

Extend `AppConfig` in `src/config.ts`:

```ts
export interface AppConfig {
  // existing fields remain unchanged
  historySiteUrl: string;
  historyDomain: string;
  maxReleaseStorageBytes: number;
}
```

Resolve and validate the archive URL once inside `loadConfig()`:

```ts
const historySiteUrl = process.env.HISTORY_SITE_URL?.trim() ||
  `http://history.localhost:${sitePort}`;
const parsedHistoryUrl = new URL(historySiteUrl);
if (!new Set(["http:", "https:"]).has(parsedHistoryUrl.protocol)) {
  throw new Error("HISTORY_SITE_URL must use http or https.");
}
const historyDomain = process.env.HISTORY_DOMAIN?.trim().toLowerCase() ||
  parsedHistoryUrl.hostname.toLowerCase();
if (!/^[a-z0-9.-]+$/.test(historyDomain)) {
  throw new Error("HISTORY_DOMAIN must be a hostname.");
}
```

Return these exact defaults:

```ts
historySiteUrl,
historyDomain,
maxReleases: positiveInteger("MAX_RELEASES", 100),
maxReleaseStorageBytes: positiveInteger(
  "MAX_RELEASE_STORAGE_BYTES",
  5_000_000_000,
),
```

- [ ] **Step 2: Implement the focused release catalog**

Create `src/releases/release-catalog.ts` with these public types and methods:

```ts
import { lstat, readdir, rm, stat } from "node:fs/promises";
import path from "node:path";
import type { RuntimePaths } from "../runtime/paths.js";

export interface ReleaseArtifact {
  id: string;
  modifiedAt: number;
  sizeBytes: number;
}

export interface ReleaseRetentionLimits {
  maxReleases: number;
  maxStorageBytes: number;
}

export function isReleaseId(value: string): boolean {
  return /^[a-zA-Z0-9-]+$/.test(value);
}

async function directoryBytes(root: string): Promise<number> {
  const pending = [root];
  let bytes = 0;
  while (pending.length > 0) {
    const directory = pending.pop();
    if (!directory) continue;
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const target = path.join(directory, entry.name);
      const details = await lstat(target);
      if (details.isDirectory()) pending.push(target);
      else if (details.isFile()) bytes += details.size;
    }
  }
  return bytes;
}

export class ReleaseCatalog {
  readonly #paths: RuntimePaths;

  constructor(paths: RuntimePaths) {
    this.#paths = paths;
  }

  async list(): Promise<ReleaseArtifact[]> {
    const entries = await readdir(this.#paths.releases, { withFileTypes: true });
    const releases = await Promise.all(entries
      .filter((entry) => entry.isDirectory() && isReleaseId(entry.name))
      .map(async (entry) => {
        const target = path.join(this.#paths.releases, entry.name);
        return {
          id: entry.name,
          modifiedAt: (await stat(target)).mtimeMs,
          sizeBytes: await directoryBytes(target),
        };
      }));
    return releases.sort((left, right) => right.modifiedAt - left.modifiedAt);
  }

  async availableIds(): Promise<Set<string>> {
    return new Set((await this.list()).map((release) => release.id));
  }

  async prune(
    currentReleaseId: string,
    limits: ReleaseRetentionLimits,
  ): Promise<void> {
    const releases = await this.list();
    const protectedIds = new Set(["initial", currentReleaseId]);
    const keep = new Set<string>();
    let bytes = 0;

    for (const release of releases) {
      if (!protectedIds.has(release.id)) continue;
      keep.add(release.id);
      bytes += release.sizeBytes;
    }
    for (const release of releases) {
      if (keep.has(release.id)) continue;
      const fitsCount = keep.size < limits.maxReleases;
      const fitsStorage = bytes + release.sizeBytes <= limits.maxStorageBytes;
      if (!fitsCount || !fitsStorage) continue;
      keep.add(release.id);
      bytes += release.sizeBytes;
    }

    await Promise.all(releases
      .filter((release) => !keep.has(release.id))
      .map((release) => rm(
        path.join(this.#paths.releases, release.id),
        { recursive: true, force: true },
      )));
  }
}
```

- [ ] **Step 3: Delegate publisher pruning to the catalog**

Change the `Publisher` constructor and pruning call in `src/releases/publisher.ts`:

```ts
constructor(
  paths: RuntimePaths,
  catalog: ReleaseCatalog,
  retention: ReleaseRetentionLimits,
) {
  this.#paths = paths;
  this.#catalog = catalog;
  this.#retention = retention;
}

await this.#catalog.prune(releaseId, this.#retention).catch((error: unknown) => {
  console.warn("Could not prune old releases:", error);
});
```

Remove the old private `#pruneOldReleases` method and its now-unused `readdir`, `stat`, and retention fields.

Construct one shared catalog in `src/index.ts` and pass it to the publisher:

```ts
const catalog = new ReleaseCatalog(paths);
const publisher = new Publisher(paths, catalog, {
  maxReleases: config.maxReleases,
  maxStorageBytes: config.maxReleaseStorageBytes,
});
```

- [ ] **Step 4: Verify compilation and retention behavior**

Run:

```powershell
npm run typecheck
npm run build
```

Expected: both commands exit 0. In Task 2, `scripts/history-smoke.mjs` will exercise count and byte pruning against temporary releases.

- [ ] **Step 5: Commit the configuration and catalog unit**

```powershell
git add src/config.ts src/index.ts src/releases/publisher.ts src/releases/release-catalog.ts
git commit -m "feat: add bounded release catalog"
```

---

### Task 2: Host-isolated archive serving

**Files:**
- Modify: `src/http/site-server.ts`
- Modify: `src/index.ts`
- Create: `scripts/history-smoke.mjs`
- Modify: `package.json`

**Interfaces:**
- Consumes: `isReleaseId()` from Task 1.
- Produces: `createSiteServer(paths, options)` where `options` contains `historyDomain` and `secureHistoryCookie`.
- Produces: an archive-only `archive_release` session cookie.

- [ ] **Step 1: Add host-aware release selection**

Change the site-server factory signature:

```ts
export interface SiteServerOptions {
  historyDomain: string;
  secureHistoryCookie: boolean;
}

export function createSiteServer(
  paths: RuntimePaths,
  options: SiteServerOptions,
): Express
```

Add cookie parsing without another runtime dependency:

```ts
const ARCHIVE_COOKIE = "archive_release";

function cookieValue(request: Request, name: string): string | undefined {
  for (const part of (request.headers.cookie || "").split(";")) {
    const separator = part.indexOf("=");
    if (separator < 0) continue;
    if (part.slice(0, separator).trim() !== name) continue;
    return decodeURIComponent(part.slice(separator + 1).trim());
  }
  return undefined;
}

function archiveCookie(releaseId: string, secure: boolean): string {
  return [
    `${ARCHIVE_COOKIE}=${encodeURIComponent(releaseId)}`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    ...(secure ? ["Secure"] : []),
  ].join("; ");
}
```

Resolve the live hostname exclusively through the pointer. On the configured archive hostname, prefer a string `release` query parameter, then the archive cookie. Validate the ID with `isReleaseId()` and verify the release directory exists before serving it. A query selection sets the cookie before sending `index.html`.

- [ ] **Step 2: Return an explicit expired response**

Add a small escaped, static HTML response named `archiveUnavailablePage()` and return status 404 for a missing, invalid, or pruned archive selection. Clear the cookie with:

```ts
response.setHeader(
  "Set-Cookie",
  `${ARCHIVE_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${
    options.secureHistoryCookie ? "; Secure" : ""
  }`,
);
```

Do not pass this response through the SPA `index.html` fallback.

- [ ] **Step 3: Inject archive settings from startup**

Update `src/index.ts`:

```ts
const siteServer = createServer(createSiteServer(paths, {
  historyDomain: config.historyDomain,
  secureHistoryCookie: new URL(config.historySiteUrl).protocol === "https:",
}));
```

- [ ] **Step 4: Add an isolated archive-serving smoke script**

Create `scripts/history-smoke.mjs`. It must:

1. Create a temporary runtime with `initial`, `release-old`, and `release-current` directories.
2. Give each release a distinct `index.html` containing `<script src="/assets/app.js"></script>` and a distinct `assets/app.js` marker.
3. Point `current-release.json` at `release-current`.
4. Start `createSiteServer()` on an ephemeral port with `historyDomain: "history.localhost"` and `secureHistoryCookie: false`.
5. Fetch `/?release=release-old` with `Host: live.localhost` and assert the current marker is served.
6. Fetch the same path with `Host: history.localhost`, capture `archive_release` from `set-cookie`, and assert the old marker is served.
7. Fetch `/assets/app.js` with the archive host and cookie and assert the old asset marker is served.
8. Fetch `/?release=../../outside` on the archive host and assert HTTP 404.
9. Delete `release-old`, repeat the cookie request, and assert HTTP 404.
10. Close the server and delete the temporary runtime in `finally`.

Use Node's built-in `assert`, `http`, filesystem, and `fetch`; add no test framework.

Add to `package.json`:

```json
"smoke:history": "node scripts/history-smoke.mjs"
```

- [ ] **Step 5: Run the archive regression checks**

```powershell
npm run build
npm run smoke:history
```

Expected output includes:

```text
✓ live origin ignores archive selectors
✓ archive selection pins index and root-relative assets
✓ invalid and expired archive selections return 404
```

- [ ] **Step 6: Commit archive serving**

```powershell
git add package.json scripts/history-smoke.mjs src/http/site-server.ts src/index.ts
git commit -m "feat: serve retained releases on the archive origin"
```

---

### Task 3: Public history API

**Files:**
- Modify: `src/types.ts`
- Modify: `src/http/control-server.ts`
- Modify: `src/index.ts`
- Modify: `scripts/history-smoke.mjs`

**Interfaces:**
- Consumes: `ReleaseCatalog.availableIds()` from Task 1.
- Produces: `GET /api/history` returning `ReleaseHistoryResponse`.

- [ ] **Step 1: Define the public response types**

Add to `src/types.ts`:

```ts
export interface ReleaseHistoryItem {
  jobId: string;
  releaseId: string;
  prompt: string;
  status: "published" | "published_error";
  publishedAt: string;
  available: boolean;
  current: boolean;
}

export interface ReleaseHistoryResponse {
  currentReleaseId: string;
  historySiteUrl: string;
  items: ReleaseHistoryItem[];
}
```

- [ ] **Step 2: Inject the catalog and add the endpoint**

Extend `createControlServer()` options with `catalog: ReleaseCatalog`, and add this route before static files:

```ts
app.get("/api/history", async (_request, response, next) => {
  try {
    const state = await store.snapshot();
    const available = await catalog.availableIds();
    const items = state.jobs
      .filter((job): job is Job & { releaseId: string } =>
        (job.status === "published" || job.status === "published_error") &&
        typeof job.releaseId === "string")
      .slice(-100)
      .reverse()
      .map((job): ReleaseHistoryItem => ({
        jobId: job.id,
        releaseId: job.releaseId,
        prompt: job.prompt,
        status: job.status,
        publishedAt: job.finishedAt || job.createdAt,
        available: available.has(job.releaseId),
        current: state.currentReleaseId === job.releaseId,
      }));
    response.json({
      currentReleaseId: state.currentReleaseId,
      historySiteUrl: config.historySiteUrl,
      items,
    } satisfies ReleaseHistoryResponse);
  } catch (error) {
    next(error);
  }
});
```

Pass the catalog from `src/index.ts` into `createControlServer()`.

- [ ] **Step 3: Extend the smoke script for retained and expired metadata**

In `scripts/history-smoke.mjs`, create a real `JobStore` state containing one retained published job, one expired published job, and one queued job. Start `createControlServer()` with a no-op runner (`isRunning: false`, `kick() {}`), request `/api/history`, and assert:

```js
assert.equal(payload.items.length, 2);
assert.equal(payload.items[0].available, true);
assert.equal(payload.items[1].available, false);
assert.equal(payload.items.some((item) => item.status === "queued"), false);
assert.equal(payload.historySiteUrl, "http://history.localhost");
```

- [ ] **Step 4: Verify the endpoint and existing smoke suite**

```powershell
npm run typecheck
npm run build
npm run smoke:history
npm run smoke
```

Expected: all commands exit 0; neither API response contains `buildLog`.

- [ ] **Step 5: Commit the history API**

```powershell
git add scripts/history-smoke.mjs src/http/control-server.ts src/index.ts src/types.ts
git commit -m "feat: expose retained generation history"
```

---

### Task 4: Interactive control-plane history preview

**Files:**
- Modify: `public/index.html`
- Modify: `public/app.js`
- Modify: `public/styles.css`
- Modify: `scripts/smoke.mjs`

**Interfaces:**
- Consumes: `GET /api/history` from Task 3.
- Consumes: existing `GET /api/state` and `state_changed` events.
- Produces: `enterHistoryPreview(item)`, `exitHistoryPreview()`, and history-row UI state.

- [ ] **Step 1: Add immutable preview controls to the HTML**

Rename the panel heading to `Generations` and add this banner before the composer:

```html
<section class="preview-banner" id="preview-banner" hidden aria-live="polite">
  <div>
    <strong>Viewing an older generation</strong>
    <span id="preview-description"></span>
  </div>
  <button id="back-to-live" type="button">Back to live</button>
</section>
```

Change the panel's accessible label to `Saved generations` and its empty copy to `Published generations will appear here.`

- [ ] **Step 2: Add explicit preview state in the browser**

In `public/app.js`, add:

```js
const previewBanner = document.querySelector("#preview-banner");
const previewDescription = document.querySelector("#preview-description");
const backToLive = document.querySelector("#back-to-live");
let historyResponse;
let previewedItem;
let submitting = false;

function syncComposer() {
  const disabled = submitting || Boolean(previewedItem);
  input.disabled = Boolean(previewedItem);
  submitButton.disabled = disabled;
  if (previewedItem) {
    formMessage.textContent = "Return to live before prompting a new change.";
  }
}

function enterHistoryPreview(item) {
  if (!historyResponse || !item.available) return;
  previewedItem = item;
  const url = new URL(historyResponse.historySiteUrl);
  url.searchParams.set("release", item.releaseId);
  frame.src = url.toString();
  previewDescription.textContent =
    `${formatTime(item.publishedAt)} · ${shortPrompt(item.prompt, 90)}`;
  previewBanner.hidden = false;
  syncComposer();
}

function exitHistoryPreview() {
  previewedItem = undefined;
  previewBanner.hidden = true;
  const siteUrl = new URL(config.publicSiteUrl);
  siteUrl.searchParams.set("release", currentReleaseId);
  frame.src = siteUrl.toString();
  formMessage.textContent = "Every build goes live automatically.";
  syncComposer();
}
```

Register `backToLive.addEventListener("click", exitHistoryPreview)`.

Change the submit handler to set `submitting = true/false` and call `syncComposer()` instead of assigning `submitButton.disabled` directly.

- [ ] **Step 3: Load and render generation metadata**

Add `refreshHistory()`:

```js
async function refreshHistory() {
  const response = await fetch("/api/history", { cache: "no-store" });
  if (!response.ok) throw new Error("History is temporarily unavailable.");
  historyResponse = await response.json();
  renderHistory(historyResponse.items);
}
```

Add an isolated failure renderer so archive metadata cannot take the queue offline:

```js
function showHistoryError(error) {
  historyResponse = undefined;
  historyList.replaceChildren();
  historyEmpty.hidden = false;
  historyEmpty.textContent = error instanceof Error
    ? error.message
    : "History is temporarily unavailable.";
}
```

Render each available item as a keyboard-accessible `<button class="history-item">`; use a non-interactive `<article>` for expired entries. Show `Live` when `item.current`, `Published error` when appropriate, and `Expired` when unavailable. Clicking a button closes the panel and calls `enterHistoryPreview(item)`.

During `renderState()`, update `currentReleaseId` but only replace `frame.src` when `previewedItem` is absent:

```js
if (config && state.currentReleaseId !== currentReleaseId) {
  currentReleaseId = state.currentReleaseId;
  if (!previewedItem) {
    const siteUrl = new URL(config.publicSiteUrl);
    siteUrl.searchParams.set("release", currentReleaseId);
    frame.src = siteUrl.toString();
  }
}
```

Load queue state first, then refresh history independently during startup:

```js
await refreshState();
await refreshHistory().catch(showHistoryError);
```

On every `state_changed` event, trigger the calls separately:

```js
eventSource.addEventListener("state_changed", () => {
  void refreshState();
  void refreshHistory().catch(showHistoryError);
});
```

Remove the old `renderHistory(state.jobs)` call from `renderState()`. If history refresh fails at any time, the queue and prompt form remain operational.

- [ ] **Step 4: Style selected, live, and expired generations**

In `public/styles.css`, make `.history-item` a full-width reset button with the existing grid layout, add visible hover/focus treatment only for enabled buttons, dim expired entries, and style `.preview-banner` above `.composer`. On narrow screens, stack the banner copy and button without covering the history panel.

Use existing color variables and typography. Do not add a new font or image asset.

- [ ] **Step 5: Extend the control-plane smoke assertion**

In `scripts/smoke.mjs`, after fetching the control page assert:

```js
const controlHtml = await controlResponse.text();
assert.match(controlHtml, /id="prompt-input"/);
assert.match(controlHtml, /id="preview-banner"/);
assert.match(controlHtml, /id="back-to-live"/);
```

- [ ] **Step 6: Verify the browser bundle and smoke suites**

```powershell
npm run typecheck
npm run build
npm run smoke:history
npm run smoke
```

Expected: all commands exit 0. Then run the local app with `MOCK_AGENT=true`, open the control plane, and verify one available row enters preview mode, disables the composer, survives a state refresh, and returns to the latest live URL.

- [ ] **Step 7: Commit the control UI**

```powershell
git add public/app.js public/index.html public/styles.css scripts/smoke.mjs
git commit -m "feat: browse saved website generations"
```

---

### Task 5: Production hostname and deployment automation

**Files:**
- Modify: `.env.example`
- Modify: `deploy/env.production.example`
- Modify: `deploy/compose.env.example`
- Modify: `deploy/compose.yaml`
- Modify: `deploy/Caddyfile`
- Modify: `scripts/deploy-vps.ps1`
- Modify: `README.md`

**Interfaces:**
- Consumes: `HISTORY_SITE_URL`, `HISTORY_DOMAIN`, `MAX_RELEASES`, and `MAX_RELEASE_STORAGE_BYTES` from Task 1.
- Produces: automatic HTTPS and reverse proxying for `history.yathuarul.xyz`.

- [ ] **Step 1: Add environment examples**

Add these exact production values where appropriate:

```dotenv
HISTORY_SITE_URL=https://history.yathuarul.xyz
HISTORY_DOMAIN=history.yathuarul.xyz
MAX_RELEASES=100
MAX_RELEASE_STORAGE_BYTES=5000000000
```

Keep secrets only in the app environment file; neither archive setting is secret.

- [ ] **Step 2: Wire Compose and Caddy**

In `deploy/compose.yaml`, pass to the app:

```yaml
HISTORY_SITE_URL: "https://${HISTORY_DOMAIN}"
HISTORY_DOMAIN: "${HISTORY_DOMAIN}"
MAX_RELEASES: "100"
MAX_RELEASE_STORAGE_BYTES: "5000000000"
```

Pass `HISTORY_DOMAIN` to Caddy. Extend the control CSP to:

```caddyfile
frame-src https://{$LIVE_DOMAIN} https://{$HISTORY_DOMAIN}
```

Add this archive site block with the same generated-site headers:

```caddyfile
{$HISTORY_DOMAIN} {
  encode zstd gzip

  header {
    Referrer-Policy "no-referrer"
    X-Content-Type-Options "nosniff"
    -Server
  }

  reverse_proxy app:4173
}
```

- [ ] **Step 3: Extend the deployment script**

Add `[string]$HistoryDomain = "history.yathuarul.xyz"` to `scripts/deploy-vps.ps1`, include it in hostname validation, pass it as the third remote domain argument, shift `ssh_user` to the fourth argument, and write:

```bash
HISTORY_DOMAIN=${history_domain}
```

to `/etc/build-a-website-together/compose.env`.

Extend the HTTPS readiness condition:

```bash
curl --fail --silent "https://${control_domain}/health" >/dev/null \
  && curl --fail --silent "https://${live_domain}/" >/dev/null \
  && curl --fail --silent "https://${history_domain}/?release=initial" >/dev/null
```

Keep `--force-recreate` so Caddy mounts the new configuration on redeploy.

- [ ] **Step 4: Document operation and DNS**

Update `README.md` to state:

- add a Porkbun `A` record named `history` pointing to `139.99.155.137`;
- History previews are interactive but view-only;
- the archive cookie pins root-relative assets;
- prompting is disabled until returning live;
- artifacts expire after the 100-release or 5 GB bound;
- the deployment script checks HTTPS for all three origins.

- [ ] **Step 5: Validate static production configuration**

```powershell
docker compose --env-file deploy/compose.env.example -f deploy/compose.yaml config
@'
$errors = $null
[System.Management.Automation.Language.Parser]::ParseFile(
  (Resolve-Path 'scripts/deploy-vps.ps1'),
  [ref]$null,
  [ref]$errors
) | Out-Null
if ($errors.Count -gt 0) { $errors | ForEach-Object { $_.ToString() }; exit 1 }
'@ | powershell -NoProfile -Command -
git diff --check
```

Expected: Compose prints all three domains and both retention values, the parser reports no errors, and `git diff --check` exits 0.

- [ ] **Step 6: Commit deployment support**

```powershell
git add .env.example README.md deploy scripts/deploy-vps.ps1
git commit -m "feat: deploy the generation archive origin"
```

---

### Task 6: Review, DNS, production deployment, and acceptance

**Files:**
- Review all files changed since commit `13dfbf4`.
- No additional production code is expected unless review or acceptance finds a concrete defect.

**Interfaces:**
- Consumes: all prior tasks.
- Produces: verified public archive history on the OVH VPS.

- [ ] **Step 1: Run the full local verification sweep**

```powershell
npm ci
npm run typecheck
npm run build
npm run smoke:history
npm run smoke
docker compose --env-file deploy/compose.env.example -f deploy/compose.yaml config
git diff --check
git status --short
```

Expected: every command exits 0 and the worktree is clean after task commits.

- [ ] **Step 2: Request a focused code review**

Use `superpowers:requesting-code-review` against base commit `13dfbf4`. Require review of:

- archive/live hostname separation;
- selector, cookie, path, symlink, and expired-release behavior;
- retention count and byte arithmetic;
- preview state under SSE updates;
- composer disabling;
- Caddy CSP and deployment health checks.

Address every blocker and important finding, rerun the affected verification, and commit each cohesive correction.

- [ ] **Step 3: Configure Porkbun DNS**

Create or confirm:

```text
Type: A
Host: history
Answer: 139.99.155.137
TTL: 600 (or Porkbun default)
```

Verify from the VPS and a public resolver:

```powershell
ssh -i C:\Users\yathu\.ssh\ovh_build_together ubuntu@139.99.155.137 "getent hosts history.yathuarul.xyz"
Resolve-DnsName history.yathuarul.xyz -Server 8.8.8.8 -Type A
```

Expected: both return `139.99.155.137`.

- [ ] **Step 4: Deploy the committed branch**

```powershell
.\scripts\deploy-vps.ps1 -AppEnvFile 'D:\code\build-a-website-together\.env'
```

Expected: Docker rebuilds the app, force-recreates Caddy, obtains archive HTTPS, and prints all three healthy URLs without exposing the environment file.

- [ ] **Step 5: Verify public history behavior**

Fetch `/api/history`, select an item with `available: true` that is not current, and record the current release ID. Use one `WebRequestSession` so the archive cookie is retained:

```powershell
$history = Invoke-RestMethod 'https://build.yathuarul.xyz/api/history'
$old = $history.items | Where-Object { $_.available -and -not $_.current } | Select-Object -First 1
$session = New-Object Microsoft.PowerShell.Commands.WebRequestSession
$page = Invoke-WebRequest "$($history.historySiteUrl)/?release=$($old.releaseId)" -WebSession $session -UseBasicParsing
$assetPath = [regex]::Match($page.Content, '(?:src|href)="([^"]+\.(?:js|css))"').Groups[1].Value
$asset = Invoke-WebRequest ([uri]::new([uri]$history.historySiteUrl, $assetPath)) -WebSession $session -UseBasicParsing
$after = Invoke-RestMethod 'https://build.yathuarul.xyz/api/history'
if ($page.StatusCode -ne 200 -or $asset.StatusCode -ne 200) { throw 'Archive page or asset failed.' }
if ($after.currentReleaseId -ne $history.currentReleaseId) { throw 'History preview changed the live release.' }
```

Also verify:

```powershell
curl.exe -sS -o NUL -w "%{http_code}" "https://history.yathuarul.xyz/?release=../../outside"
```

Expected: invalid selector returns 404.

- [ ] **Step 6: Verify runtime cleanup and browser behavior**

On the VPS, confirm app/Caddy health and zero stale generated-build containers, volumes, and workspaces. In a browser:

1. Open the History panel.
2. Select an available old generation.
3. Interact with its page and confirm its assets load.
4. Confirm the prompt composer is disabled.
5. Let a state refresh occur and confirm the archive remains selected.
6. Click `Back to live` and confirm the latest release appears and prompting is enabled.
7. Confirm an expired row, if present, is visibly disabled.

- [ ] **Step 7: Run verification-before-completion and publish the branch**

Use `superpowers:verification-before-completion`, rerun every final command it requires, then push:

```powershell
git push -u origin codex/release-history
```

Open a ready pull request that summarizes the archive origin, view-only semantics, retention limits, DNS requirement, and production verification evidence.
