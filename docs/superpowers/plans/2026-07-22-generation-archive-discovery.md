# Generation Archive Discovery Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the prompt-only Generations drawer with a searchable thumbnail workspace backed by AI titles, fixed categories, per-release manifests, and non-blocking Playwright screenshots.

**Architecture:** Extend the existing agent result and publication pipeline with normalized metadata stored in a system-owned release manifest. A single-concurrency thumbnail worker updates that manifest after publication, while the history API merges safe manifest data into the existing durable job timeline and the React control plane filters the bounded result set locally.

**Tech Stack:** Node.js 22, TypeScript 7, Express 5, React 19, Vitest, React Testing Library, Playwright 1.61 Chromium, Docker Compose, Caddy.

## Global Constraints

- Every release must become live automatically before thumbnail capture begins; metadata and screenshot failures must not disable prompting or publication.
- New titles come from the existing OpenRouter agent run. Do not add a second AI request.
- Categories are exactly `game`, `tool`, `art`, `website`, and `experiment`; invalid or absent values become `experiment`.
- Titles are plain text, at most 80 Unicode code points, with a deterministic prompt-derived fallback.
- Store system metadata at `.archive/manifest.json` and screenshots at `.archive/thumbnail.jpg` inside each retained release.
- Never serve `/.archive` through the generated-site origin.
- Thumbnail capture is viewport-only `960 x 600` JPEG, single-concurrency, time-bounded, and best effort.
- Default gallery state is Working + All categories + newest first; Failed is a separate status choice.
- Search matches case-insensitive title and complete original prompt in the browser; do not add a database, pagination, or server-side search.
- Selecting a card opens details only. The iframe changes only after `View generation`.
- Preserve archive-origin isolation, release-ID validation, preview pinning, `Back to live`, SSE trailing refreshes, last-good history data, current retention bounds, and prompt disabling during archived preview.
- Preserve expired job metadata. Unavailable releases remain discoverable but cannot be opened.
- Do not add popular sorting, sharing, remixing, restoration, accounts, free-form tags, or unrelated refactoring.
- Per the user's explicit instruction, do not invoke the Superpowers TDD skill or use a separate TDD workflow. Implement each focused unit, then add and run its regression tests before committing.

## File Structure

- Create `src/releases/generation-metadata.ts`: pure title/category validation and deterministic fallback.
- Create `src/releases/release-archive-store.ts`: validated manifest reads, atomic writes, legacy materialization, and fixed thumbnail access.
- Create `src/releases/thumbnail-capture.ts`: Playwright capture and private-network request guard.
- Create `src/releases/thumbnail-worker.ts`: deduplicated single-concurrency queue, reconciliation, state transitions, and lifecycle.
- Modify `src/shared/contracts.ts`: shared metadata, category, and thumbnail contract fields.
- Modify `src/types.ts`: server agent metadata and publication types.
- Modify `src/agent/openrouter-agent.ts`: request title/category in `finish` and normalize every exit.
- Modify `src/agent/mock-agent.ts`: conform to the same metadata result.
- Modify `src/releases/publisher.ts`: create the initial manifest before selecting a release.
- Modify `src/queue/job-runner.ts`: normalize fallback metadata and enqueue capture only after durable publication and pruning.
- Modify `src/http/control-server.ts`: enrich history and serve ready thumbnails.
- Modify `src/http/site-server.ts`: deny generated access to `/.archive`.
- Modify `src/index.ts`: construct, reconcile, and close the archive services.
- Create backend tests under `client/src/test/` because the existing Vitest configuration already includes Node-environment server tests there.
- Create `client/src/components/generations/filter-generations.ts`: pure status/category/search/newest selector.
- Create `client/src/components/generations/GenerationThumbnail.tsx`: image and state-specific placeholders.
- Create `client/src/components/generations/GenerationCard.tsx`: accessible summary card.
- Create `client/src/components/generations/GenerationGrid.tsx`: results, empty states, and focus recovery.
- Create `client/src/components/generations/GenerationToolbar.tsx`: controlled search/status/category inputs.
- Create `client/src/components/generations/GenerationDetails.tsx`: full prompt, metadata, and deliberate view action.
- Create `client/src/components/generations/GenerationWorkspace.tsx`: modal workspace, local filters/details, focus trap, Escape, and close behavior.
- Delete `client/src/components/GenerationPanel.tsx` and `client/src/components/GenerationRow.tsx` after the workspace is integrated.
- Replace `client/src/components/GenerationPanel.test.tsx` with focused generation workspace/filter tests.
- Modify `client/src/App.tsx`, `client/src/components/AppHeader.tsx`, `client/src/App.test.tsx`, and `client/src/styles/global.css`: connect the workspace without changing preview ownership.
- Modify `package.json`, `package-lock.json`, `deploy/Dockerfile`, and `deploy/compose.yaml`: provide Chromium in the production app container.
- Modify `scripts/history-smoke.mjs` and `scripts/smoke.mjs`: cover manifest secrecy, enriched history, workspace focus, details, and explicit preview selection.
- Modify `README.md`: document archive discovery, browser runtime, API fields, and degraded-thumbnail behavior.

---

### Task 1: Add the generation metadata contract to both agents

**Files:**
- Create: `src/releases/generation-metadata.ts`
- Modify: `src/shared/contracts.ts`
- Modify: `src/types.ts`
- Modify: `src/agent/openrouter-agent.ts`
- Modify: `src/agent/mock-agent.ts`
- Modify: `src/http/control-server.ts`
- Modify: `client/src/App.test.tsx`
- Modify: `client/src/components/GenerationPanel.test.tsx`
- Modify: `client/src/components/PreviewBanner.test.tsx`
- Modify: `client/src/hooks/useGenerationHistory.test.tsx`
- Modify: `client/src/hooks/usePreviewSelection.test.tsx`
- Create: `client/src/test/generation-metadata.test.ts`

**Interfaces:**
- Produces: `GenerationCategory`, `GenerationMetadata`, `GENERATION_CATEGORIES`.
- Produces: `normalizeGenerationMetadata(prompt, candidate)` returning a valid `GenerationMetadata` for every input.
- Changes: `AgentResult.metadata` becomes required for successful agent returns.
- Preserves: one OpenRouter completion loop and the existing file-tool boundary.

- [ ] **Step 1: Add the shared category and history fields**

In `src/shared/contracts.ts`, add these declarations before `ReleaseHistoryItem`, then extend the item exactly as shown:

```ts
export const GENERATION_CATEGORIES = [
  "game",
  "tool",
  "art",
  "website",
  "experiment",
] as const;

export type GenerationCategory = typeof GENERATION_CATEGORIES[number];

export interface GenerationMetadata {
  title: string;
  category: GenerationCategory;
}

export type ThumbnailState = "pending" | "ready" | "failed" | "unavailable";

export interface ReleaseHistoryItem {
  jobId: string;
  releaseId: string;
  prompt: string;
  title: string;
  category: GenerationCategory;
  status: "published" | "published_error";
  publishedAt: string;
  available: boolean;
  current: boolean;
  thumbnailState: ThumbnailState;
  thumbnailUrl?: string;
}
```

- [ ] **Step 2: Implement the pure metadata normalizer**

Create `src/releases/generation-metadata.ts`:

```ts
import {
  GENERATION_CATEGORIES,
  type GenerationCategory,
  type GenerationMetadata,
} from "../shared/contracts.js";

const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f-\u009f]/gu;
const categories = new Set<string>(GENERATION_CATEGORIES);

function truncate(value: string, maximum: number): string {
  const points = Array.from(value);
  if (points.length <= maximum) return value;
  return `${points.slice(0, maximum - 1).join("").trimEnd()}…`;
}

function clean(value: string): string {
  return value.replace(CONTROL_CHARACTERS, " ").replace(/\s+/gu, " ").trim();
}

export function fallbackGenerationTitle(prompt: string): string {
  const words = clean(prompt).split(/\s+/u).filter(Boolean).slice(0, 6);
  return words.length > 0 ? truncate(words.join(" "), 60) : "Untitled generation";
}

export function normalizeGenerationMetadata(
  prompt: string,
  candidate?: { title?: unknown; category?: unknown },
): GenerationMetadata {
  const proposedTitle = typeof candidate?.title === "string"
    ? clean(candidate.title)
    : "";
  const title = proposedTitle && Array.from(proposedTitle).length <= 80
    ? proposedTitle
    : fallbackGenerationTitle(prompt);
  const proposedCategory = typeof candidate?.category === "string"
    ? candidate.category.trim().toLowerCase()
    : "";
  const category: GenerationCategory = categories.has(proposedCategory)
    ? proposedCategory as GenerationCategory
    : "experiment";
  return { title, category };
}
```

- [ ] **Step 3: Make agent results carry normalized metadata**

In `src/types.ts`, import `GenerationMetadata` and change `AgentResult`:

```ts
import type { GenerationMetadata, PublicJob } from "./shared/contracts.js";

export interface AgentResult {
  summary: string;
  model: string;
  metadata: GenerationMetadata;
}
```

In `src/agent/openrouter-agent.ts`, add `title` and `category` to the `finish` tool schema, listing every enum value and requiring all three properties:

```ts
properties: {
  summary: { type: "string" },
  title: {
    type: "string",
    description: "A short human-readable title, approximately two to six words.",
  },
  category: {
    type: "string",
    enum: ["game", "tool", "art", "website", "experiment"],
  },
},
required: ["summary", "title", "category"],
```

Import `normalizeGenerationMetadata`. For an assistant response with no tool calls, return fallback metadata:

```ts
return {
  summary: assistant.content?.trim() || "Agent finished without a summary.",
  model: this.#config.openRouterModel,
  metadata: normalizeGenerationMetadata(prompt),
};
```

For the `finish` call, tolerate absent or malformed metadata while preserving the summary:

```ts
return {
  summary: typeof summary === "string" ? summary : "Frontend updated.",
  model: this.#config.openRouterModel,
  metadata: normalizeGenerationMetadata(prompt, {
    title: argumentsValue.title,
    category: argumentsValue.category,
  }),
};
```

Update the system prompt with one final sentence:

```text
When you finish, provide a short gallery title and choose exactly one category: game, tool, art, website, or experiment.
```

In both branches of `MockAgent.edit`, add:

```ts
metadata: normalizeGenerationMetadata(prompt, {
  title: prompt,
  category: prompt.toLowerCase().includes("game") ? "game" : "website",
}),
```

- [ ] **Step 4: Keep the pre-manifest history API and fixtures type-safe**

Until Task 3 can merge manifests, normalize each job prompt in the existing `/api/history` mapping and return transitional values:

```ts
const metadata = normalizeGenerationMetadata(job.prompt);
return {
  jobId: job.id,
  releaseId: job.releaseId,
  prompt: job.prompt,
  ...metadata,
  status: job.status,
  publishedAt: job.finishedAt || job.createdAt,
  available: available.has(job.releaseId),
  current: state.currentReleaseId === job.releaseId,
  thumbnailState: available.has(job.releaseId) ? "pending" : "unavailable",
} satisfies ReleaseHistoryItem;
```

Update every existing test helper that constructs a `ReleaseHistoryItem` in `App.test.tsx`, `GenerationPanel.test.tsx`, `PreviewBanner.test.tsx`, `useGenerationHistory.test.tsx`, and `usePreviewSelection.test.tsx` with:

```ts
title: prompt,
category: "experiment",
thumbnailState: overrides.thumbnailState ?? (overrides.available === false
  ? "unavailable"
  : "pending"),
```

Keep each helper's existing override order so later tests can request `ready` or `failed` explicitly.

- [ ] **Step 5: Add metadata regression tests**

Create `client/src/test/generation-metadata.test.ts` with the Node environment and these cases:

```ts
// @vitest-environment node

import { describe, expect, it } from "vitest";
import {
  fallbackGenerationTitle,
  normalizeGenerationMetadata,
} from "../../../src/releases/generation-metadata";

describe("generation metadata", () => {
  it("accepts a cleaned AI title and case-normalized fixed category", () => {
    expect(normalizeGenerationMetadata("prompt", {
      title: "  Neon\u0000   Chess  ",
      category: "GAME",
    })).toEqual({ title: "Neon Chess", category: "game" });
  });

  it("falls back for missing, overlong, or invalid metadata", () => {
    const prompt = "Build a collaborative horse drawing canvas for everyone";
    expect(normalizeGenerationMetadata(prompt, {
      title: "x".repeat(81),
      category: "social-network",
    })).toEqual({
      title: "Build a collaborative horse drawing canvas",
      category: "experiment",
    });
  });

  it("uses an explicit empty-prompt fallback and counts Unicode code points", () => {
    expect(fallbackGenerationTitle(" \u0000 ")).toBe("Untitled generation");
    expect(normalizeGenerationMetadata("fallback", {
      title: "🐴".repeat(80),
      category: "art",
    }).title).toBe("🐴".repeat(80));
  });
});
```

- [ ] **Step 6: Verify and commit the metadata boundary**

Run:

```powershell
npm run typecheck
npm run test:client -- --run client/src/test/generation-metadata.test.ts
```

Expected: both commands exit 0 and all three metadata tests pass.

Commit:

```powershell
git add src/shared/contracts.ts src/types.ts src/releases/generation-metadata.ts src/agent/openrouter-agent.ts src/agent/mock-agent.ts src/http/control-server.ts client/src/App.test.tsx client/src/components/GenerationPanel.test.tsx client/src/components/PreviewBanner.test.tsx client/src/hooks/useGenerationHistory.test.tsx client/src/hooks/usePreviewSelection.test.tsx client/src/test/generation-metadata.test.ts
git commit -m "feat: add generation archive metadata"
```

---

### Task 2: Persist system-owned release manifests atomically

**Files:**
- Create: `src/releases/release-archive-store.ts`
- Modify: `src/releases/publisher.ts`
- Modify: `src/queue/job-runner.ts`
- Modify: `src/index.ts`
- Modify: `client/src/test/job-store.test.ts`
- Create: `client/src/test/release-archive-store.test.ts`

**Interfaces:**
- Produces: `ReleaseArchiveManifestV1`, `ReleaseArchiveStore.read`, `writeInitial`, `ensureLegacy`, `writeThumbnail`, `markThumbnailFailed`, and `readyThumbnailPath`.
- Changes: `Publisher.publish(jobId, workspace, buildResult, metadata)` requires prompt/title/category/publishedAt.
- Produces: a complete pending manifest before `current-release.json` selects the new release.

- [ ] **Step 1: Create the manifest repository and validators**

Create `src/releases/release-archive-store.ts` with these public shapes:

```ts
import { access, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import {
  GENERATION_CATEGORIES,
  type GenerationCategory,
} from "../shared/contracts.js";
import type { Job } from "../types.js";
import type { RuntimePaths } from "../runtime/paths.js";
import { fallbackGenerationTitle } from "./generation-metadata.js";
import { isReleaseId } from "./release-catalog.js";

export type ManifestThumbnailState = "pending" | "ready" | "failed";

export interface ReleaseArchiveManifestV1 {
  schemaVersion: 1;
  releaseId: string;
  jobId: string;
  prompt: string;
  title: string;
  category: GenerationCategory;
  status: "published" | "published_error";
  publishedAt: string;
  thumbnail: {
    state: ManifestThumbnailState;
    updatedAt?: string;
    lastError?: string;
  };
}

export interface InitialReleaseArchiveMetadata {
  jobId: string;
  prompt: string;
  title: string;
  category: GenerationCategory;
  status: "published" | "published_error";
  publishedAt: string;
}

export type PublishedJob = Job & {
  releaseId: string;
  status: "published" | "published_error";
};
```

Implement strict parsing: require schema version 1, exact release identity, non-empty bounded strings, a valid ISO timestamp, a fixed category/status/thumbnail state, and bounded optional diagnostics. Return `undefined` and log one concise warning for malformed JSON or schema instead of throwing through `/api/history`.

Use these fixed paths only after `isReleaseId` succeeds:

```ts
const archiveDirectory = path.join(paths.releases, releaseId, ".archive");
const manifestPath = path.join(archiveDirectory, "manifest.json");
const thumbnailPath = path.join(archiveDirectory, "thumbnail.jpg");
```

All JSON and image writes must use a unique temporary sibling containing `process.pid` and `crypto.randomUUID()`, followed by `rename`. `writeThumbnail` writes the JPEG first, then atomically changes the manifest to `ready`; `markThumbnailFailed` preserves identity fields, caps `lastError` to 1,000 characters, and changes only the thumbnail subrecord.

Implement legacy materialization exactly through this interface:

```ts
async ensureLegacy(job: PublishedJob): Promise<ReleaseArchiveManifestV1 | undefined> {
  const existing = await this.read(job.releaseId);
  if (existing) return existing;
  if (!(await this.releaseExists(job.releaseId))) return undefined;
  return this.writeInitial(job.releaseId, {
    jobId: job.id,
    prompt: job.prompt,
    title: fallbackGenerationTitle(job.prompt),
    category: "experiment",
    status: job.status,
    publishedAt: job.finishedAt || job.createdAt,
  });
}
```

`readyThumbnailPath(releaseId)` returns the fixed thumbnail path only when a valid manifest says `ready` and the file exists; otherwise it returns `undefined`.

- [ ] **Step 2: Write the initial manifest during publication**

Inject `ReleaseArchiveStore` as the fourth constructor argument, preserving the current first three arguments:

```ts
constructor(
  paths: RuntimePaths,
  catalog: ReleaseCatalog,
  retention: ReleaseRetentionLimits,
  archive: ReleaseArchiveStore,
)
```

Change the publication method signature:

```ts
async publish(
  jobId: string,
  workspace: string,
  buildResult: BuildResult,
  metadata: {
    prompt: string;
    title: string;
    category: GenerationCategory;
    publishedAt: string;
  },
): Promise<PublishResult>
```

After copying build output or writing the error page, but before writing the current pointer, call:

```ts
await this.#archive.writeInitial(releaseId, {
  jobId,
  prompt: metadata.prompt,
  title: metadata.title,
  category: metadata.category,
  status: buildResult.ok ? "published" : "published_error",
  publishedAt: metadata.publishedAt,
});
```

- [ ] **Step 3: Pass one timestamp and normalized metadata from the job runner**

In `JobRunner.#drain`, derive the metadata even when agent execution failed:

```ts
const metadata = agentResult?.metadata ?? normalizeGenerationMetadata(job.prompt);
const publishedAt = new Date().toISOString();
const publication = await this.#publisher.publish(
  job.id,
  workspace,
  buildResult,
  { prompt: job.prompt, publishedAt, ...metadata },
);
```

Pass that same `publishedAt` as `finishedAt` to `recordPublication`; do not create a second timestamp.

In `src/index.ts`, create one `ReleaseArchiveStore(paths)` and pass it as the fourth `Publisher` argument. Thumbnail wiring is deliberately deferred to Task 4. Update the `Publisher` construction in `client/src/test/job-store.test.ts` with a store over the same temporary paths.

- [ ] **Step 4: Update publisher tests and add manifest-store coverage**

Update both `publisher.publish` calls in `client/src/test/job-store.test.ts` to pass:

```ts
{
  prompt: "Recovered publication",
  title: "Recovered publication",
  category: "experiment",
  publishedAt: "2026-07-22T00:04:00.000Z",
}
```

Create `client/src/test/release-archive-store.test.ts` with Node-environment cases that:

- create a valid release directory and assert `writeInitial`/`read` round-trip every field;
- assert the current pointer is not written when initial manifest creation fails;
- corrupt `manifest.json` and assert `read` returns `undefined` without throwing;
- create a legacy published job and assert `ensureLegacy` uses prompt title + `experiment`;
- call `writeThumbnail(Buffer.from("jpeg"))`, assert `readyThumbnailPath` exists, and assert the manifest is `ready`;
- call `markThumbnailFailed` and assert only the thumbnail state/diagnostic changed;
- reject `../escape` before deriving a filesystem path.

Use the existing temporary-directory cleanup pattern from `client/src/test/job-store.test.ts` rather than introducing another test utility.

- [ ] **Step 5: Verify and commit manifest persistence**

Run:

```powershell
npm run typecheck
npm run test:client -- --run client/src/test/release-archive-store.test.ts client/src/test/job-store.test.ts
```

Expected: typecheck exits 0; manifest and publisher tests pass.

Commit:

```powershell
git add src/releases/release-archive-store.ts src/releases/publisher.ts src/queue/job-runner.ts src/index.ts client/src/test/job-store.test.ts client/src/test/release-archive-store.test.ts
git commit -m "feat: persist release archive manifests"
```

---

### Task 3: Enrich history and protect archive files

**Files:**
- Modify: `src/http/control-server.ts`
- Modify: `src/http/site-server.ts`
- Modify: `src/index.ts`
- Create: `client/src/test/history-api.test.ts`
- Modify: `scripts/history-smoke.mjs`

**Interfaces:**
- Consumes: `ReleaseArchiveStore.read` and `readyThumbnailPath` from Task 2.
- Produces: enriched `GET /api/history` items and `GET /api/history/:releaseId/thumbnail`.
- Produces: generated-site 404 for every `/.archive` path.

- [ ] **Step 1: Merge validated manifest data into history**

Inject `archive: ReleaseArchiveStore` into `createControlServer`. Keep the durable job list authoritative and replace the synchronous history mapping with `Promise.all`:

```ts
const publishedJobs = state.jobs
  .filter((job): job is PublishedJob =>
    (job.status === "published" || job.status === "published_error") &&
    typeof job.releaseId === "string")
  .slice(-100)
  .reverse();

const items = await Promise.all(publishedJobs.map(async (job) => {
  const isAvailable = available.has(job.releaseId);
  const manifest = isAvailable ? await archive.read(job.releaseId) : undefined;
  const fallback = normalizeGenerationMetadata(job.prompt);
  const readyPath = manifest?.thumbnail.state === "ready"
    ? await archive.readyThumbnailPath(job.releaseId)
    : undefined;
  return {
    jobId: job.id,
    releaseId: job.releaseId,
    prompt: job.prompt,
    title: manifest?.title ?? fallback.title,
    category: manifest?.category ?? fallback.category,
    status: job.status,
    publishedAt: job.finishedAt || job.createdAt,
    available: isAvailable,
    current: state.currentReleaseId === job.releaseId,
    thumbnailState: !isAvailable
      ? "unavailable" as const
      : readyPath
        ? "ready" as const
        : manifest?.thumbnail.state === "ready"
          ? "failed" as const
          : manifest?.thumbnail.state ?? "pending" as const,
    ...(readyPath
      ? { thumbnailUrl: `/api/history/${encodeURIComponent(job.releaseId)}/thumbnail` }
      : {}),
  } satisfies ReleaseHistoryItem;
}));
```

Do not materialize legacy manifests in the request handler; Task 4 startup reconciliation owns writes.

- [ ] **Step 2: Serve only validated ready JPEGs**

Register this route before static client delivery:

```ts
app.get("/api/history/:releaseId/thumbnail", async (request, response, next) => {
  try {
    const releaseId = request.params.releaseId;
    if (!releaseId || !isReleaseId(releaseId)) {
      response.setHeader("Cache-Control", "no-store");
      response.status(404).end();
      return;
    }
    const target = await archive.readyThumbnailPath(releaseId);
    if (!target) {
      response.setHeader("Cache-Control", "no-store");
      response.status(404).end();
      return;
    }
    response.setHeader("Content-Type", "image/jpeg");
    response.setHeader("X-Content-Type-Options", "nosniff");
    response.setHeader("Cache-Control", "public, max-age=31536000, immutable");
    response.sendFile(target, (error) => {
      if (!error) return;
      const code = (error as NodeJS.ErrnoException).code;
      if (!response.headersSent && (code === "ENOENT" || code === "ENOTDIR")) {
        response.setHeader("Cache-Control", "no-store");
        response.status(404).end();
        return;
      }
      next(error);
    });
  } catch (error) {
    next(error);
  }
});
```

- [ ] **Step 3: Deny generated access to reserved archive files**

At the beginning of the site-server middleware, before release resolution or SPA fallback, add:

```ts
if (request.path === "/.archive" || request.path.startsWith("/.archive/")) {
  response.status(404).type("text").send("Not found");
  return;
}
```

This applies on both live and history hosts.

- [ ] **Step 4: Add API and file-boundary regression tests**

Create `client/src/test/history-api.test.ts` using `// @vitest-environment node`, a temporary runtime tree, a real `JobStore`, `ReleaseCatalog`, and `ReleaseArchiveStore`, and a real ephemeral `node:http` server around `createControlServer`.

Cover these exact assertions:

```ts
expect(item).toMatchObject({
  title: "Neon Chess",
  category: "game",
  thumbnailState: "ready",
  thumbnailUrl: `/api/history/${releaseId}/thumbnail`,
});
expect(await thumbnailResponse.arrayBuffer()).toEqual(
  Uint8Array.from(Buffer.from("jpeg")).buffer,
);
expect(thumbnailResponse.headers.get("content-type")).toContain("image/jpeg");
expect(thumbnailResponse.headers.get("cache-control")).toContain("immutable");
```

Also assert fallback metadata for malformed/missing manifests, `unavailable` for pruned directories, no thumbnail URL unless ready, non-cacheable 404 for invalid IDs, and no build log/path/manifest diagnostic in JSON.

Extend `scripts/history-smoke.mjs` to request `/.archive/manifest.json` from both live and archive hosts and require HTTP 404 rather than the SPA index.

- [ ] **Step 5: Verify and commit the enriched history boundary**

Run:

```powershell
npm run typecheck
npm run test:client -- --run client/src/test/history-api.test.ts
npm run build
npm run smoke:history
```

Expected: all commands exit 0; smoke output confirms archive selection still works and reserved files return 404.

Commit:

```powershell
git add src/http/control-server.ts src/http/site-server.ts src/index.ts client/src/test/history-api.test.ts scripts/history-smoke.mjs
git commit -m "feat: expose enriched generation history"
```

---

### Task 4: Capture and backfill thumbnails without blocking publication

**Files:**
- Create: `src/releases/thumbnail-capture.ts`
- Create: `src/releases/thumbnail-worker.ts`
- Modify: `src/queue/job-runner.ts`
- Modify: `src/index.ts`
- Modify: `package.json`
- Modify: `package-lock.json`
- Create: `client/src/test/thumbnail-capture.test.ts`
- Create: `client/src/test/thumbnail-worker.test.ts`

**Interfaces:**
- Produces: `ThumbnailCapture.capture(releaseId): Promise<Buffer>` and `close()`.
- Produces: `ThumbnailWorker.enqueue`, `reconcile`, `idle`, and `close`.
- Consumes: manifest state methods from Task 2 and existing `state_changed` events.
- Preserves: the FIFO job runner never awaits screenshot completion.

- [ ] **Step 1: Install Playwright as a runtime dependency**

Run:

```powershell
npm install playwright@1.61.1
```

Expected: `playwright` appears under `dependencies`, the lockfile uses 1.61.1, and the existing `@playwright/test` development dependency remains pinned compatibly.

- [ ] **Step 2: Implement the capture network guard and Playwright adapter**

Create `src/releases/thumbnail-capture.ts` with this public contract:

```ts
export interface ThumbnailCapture {
  capture(releaseId: string): Promise<Buffer>;
  close(): Promise<void>;
}

export interface PlaywrightThumbnailCaptureOptions {
  sitePort: number;
  historyDomain: string;
  timeoutMs?: number;
}

export function isBlockedCaptureUrl(raw: string, allowedOrigin: string): boolean;

export type ResolveHostname = (hostname: string) => Promise<string[]>;

export function isBlockedCaptureRequest(
  raw: string,
  allowedOrigin: string,
  resolveHostname?: ResolveHostname,
): Promise<boolean>;

export class PlaywrightThumbnailCapture implements ThumbnailCapture {
  constructor(options: PlaywrightThumbnailCaptureOptions);
  capture(releaseId: string): Promise<Buffer>;
  close(): Promise<void>;
}
```

Use `http://127.0.0.1:${sitePort}` as the exact allowed internal origin. Validate the release ID with `isReleaseId` before building its URL. For requests to that origin, override only the request `Host` header to `historyDomain` so the existing site server selects the archive release without depending on Caddy or public DNS. Allow `data:` and `blob:` resources. Abort `file:` plus other loopback, `.localhost`, RFC 1918, IPv6 loopback/unique-local/link-local, `169.254.169.254`, and `metadata.google.internal` destinations.

`isBlockedCaptureUrl` performs the scheme, literal-IP, and known-host checks synchronously. `isBlockedCaptureRequest` additionally resolves every non-allowed HTTP(S)/WebSocket hostname with `node:dns/promises.lookup({ all: true, verbatim: true })` and blocks the request when any returned address is private/link-local/metadata space. Cache resolution results only for the lifetime of one browser context. Tests inject a deterministic resolver. This keeps public CDN assets available without trusting a public-looking hostname that resolves into the VPS network.

The capture body must follow this lifecycle:

```ts
const context = await browser.newContext({
  viewport: { width: 960, height: 600 },
  deviceScaleFactor: 1,
  acceptDownloads: false,
});
try {
  await context.route("**/*", async (route) => {
    const url = new URL(route.request().url());
    if (await isBlockedCaptureRequest(url.toString(), allowedOrigin)) {
      await route.abort("blockedbyclient");
      return;
    }
    if (url.origin === allowedOrigin) {
      await route.continue({
        headers: { ...route.request().headers(), host: options.historyDomain },
      });
      return;
    }
    await route.continue();
  });
  await context.routeWebSocket(/.*/, async (route) => {
    if (await isBlockedCaptureRequest(route.url(), allowedOrigin)) {
      return route.close({ code: 1008, reason: "Blocked destination" });
    }
    route.connectToServer();
  });
  const page = await context.newPage();
  page.on("dialog", (dialog) => void dialog.dismiss());
  await page.goto(`${allowedOrigin}/?release=${encodeURIComponent(releaseId)}`, {
    waitUntil: "domcontentloaded",
    timeout: options.timeoutMs ?? 10_000,
  });
  await page.waitForTimeout(1_000);
  return await page.screenshot({ type: "jpeg", quality: 76, fullPage: false });
} finally {
  await context.close();
}
```

Lazily launch one headless Chromium process with `chromium.launch({ headless: true, chromiumSandbox: true })`; never add `--no-sandbox`. If it exits or disconnects, clear the cached browser so a later item can relaunch it. Always close it in `close()`.

- [ ] **Step 3: Implement the deduplicated single-concurrency worker**

Create `src/releases/thumbnail-worker.ts` with constructor dependencies rather than hard-coded globals:

```ts
export interface ThumbnailWorkerOptions {
  archive: ReleaseArchiveStore;
  capture: ThumbnailCapture;
  events: EventEmitter;
}

export class ThumbnailWorker {
  constructor(options: ThumbnailWorkerOptions);
  enqueue(releaseId: string): void;
  reconcile(jobs: Job[]): Promise<void>;
  idle(): Promise<void>;
  close(): Promise<void>;
}
```

Maintain `queued`, `attempted`, and FIFO arrays. `enqueue` ignores invalid IDs, duplicates, and releases already attempted during this process; the asynchronous drain skips any item that has become ready. `#drain` awaits one capture at a time:

Define the worker's bounded error conversion locally:

```ts
function errorMessage(error: unknown): string {
  const value = error instanceof Error ? error.stack || error.message : String(error);
  return value.slice(0, 1_000);
}

function logFailure(error: unknown): void {
  console.warn("Could not update generation thumbnail metadata:", error);
}
```

```ts
try {
  const manifest = await archive.read(releaseId);
  if (!manifest || manifest.thumbnail.state === "ready") continue;
  const jpeg = await capture.capture(releaseId);
  await archive.writeThumbnail(releaseId, jpeg);
} catch (error) {
  await archive.markThumbnailFailed(releaseId, errorMessage(error)).catch(logFailure);
} finally {
  events.emit("state_changed");
}
```

`reconcile(jobs)` filters completed jobs with a release ID, calls `ensureLegacy`, and enqueues each non-ready available result. It returns after discovery/enqueueing, not after all screenshots. `idle()` awaits the current drain promise. `close()` stops accepting work, awaits `idle()`, then closes capture.

- [ ] **Step 4: Wire publication, startup reconciliation, and shutdown**

Inject a narrow `{ enqueue(releaseId: string): void }` dependency into `JobRunner`. After durable `recordPublication` and awaited `publisher.prune`, call:

```ts
this.#thumbnails.enqueue(publication.releaseId);
```

Do not await `idle()` or capture from the job runner.

In `src/index.ts`, construct `PlaywrightThumbnailCapture` and `ThumbnailWorker` from the existing `sitePort`, `historyDomain`, archive store, and event emitter. Start both HTTP servers first, then:

```ts
runner.kick();
void thumbnails.reconcile((await store.snapshot()).jobs).catch((error: unknown) => {
  console.warn("Could not reconcile generation thumbnails:", error);
});
```

During shutdown, call `await thumbnails.close()` before closing the site server so an in-flight internal capture can finish within its timeout.

- [ ] **Step 5: Add capture and worker regression tests**

Create `client/src/test/thumbnail-capture.test.ts` and test `isBlockedCaptureUrl` with a table containing:

```ts
[
  ["http://127.0.0.1:4173/asset.js", false],
  ["http://127.0.0.1:3000/api/state", true],
  ["http://localhost:3000/", true],
  ["http://10.0.0.4/", true],
  ["http://172.16.0.4/", true],
  ["http://192.168.1.4/", true],
  ["http://169.254.169.254/latest/meta-data", true],
  ["http://[::1]/", true],
  ["https://cdn.example.com/app.js", false],
  ["file:///etc/passwd", true],
  ["data:image/png;base64,AA==", false],
]
```

Also inject a resolver returning `10.20.30.40` for `internal.example` and assert `isBlockedCaptureRequest("https://internal.example/", allowedOrigin, resolver)` is true; return `93.184.216.34` and assert the same public-looking request is allowed.

Create `client/src/test/thumbnail-worker.test.ts` with a fake capture that tracks active calls and returns distinct buffers. Enqueue three releases, force the second to throw, await `idle`, and assert:

```ts
expect(maximumActive).toBe(1);
expect(await archive.read("release-one")).toMatchObject({
  thumbnail: { state: "ready" },
});
expect(await archive.read("release-two")).toMatchObject({
  thumbnail: { state: "failed" },
});
expect(eventsEmitted).toBe(3);
```

Also cover enqueue deduplication, no retry within one process, legacy materialization during reconciliation, missing/pruned releases, and `close()` waiting for an in-flight item.

- [ ] **Step 6: Verify publication remains independent and commit**

Run:

```powershell
npm run typecheck
npm run test:client -- --run client/src/test/thumbnail-capture.test.ts client/src/test/thumbnail-worker.test.ts client/src/test/job-store.test.ts
npm run build
```

Expected: all commands exit 0; the worker test reports maximum concurrency 1.

Commit:

```powershell
git add package.json package-lock.json src/releases/thumbnail-capture.ts src/releases/thumbnail-worker.ts src/queue/job-runner.ts src/index.ts client/src/test/thumbnail-capture.test.ts client/src/test/thumbnail-worker.test.ts
git commit -m "feat: capture generation thumbnails"
```

---

### Task 5: Build the gallery selectors and presentation components

**Files:**
- Create: `client/src/components/generations/filter-generations.ts`
- Create: `client/src/components/generations/filter-generations.test.ts`
- Create: `client/src/components/generations/GenerationThumbnail.tsx`
- Create: `client/src/components/generations/GenerationCard.tsx`
- Create: `client/src/components/generations/GenerationDetails.tsx`
- Create: `client/src/components/generations/GenerationToolbar.tsx`
- Create: `client/src/components/generations/GenerationCard.test.tsx`
- Create: `client/src/components/generations/GenerationDetails.test.tsx`

**Interfaces:**
- Produces: `GenerationFilters`, `DEFAULT_GENERATION_FILTERS`, and `filterGenerations`.
- Produces: stateless card, thumbnail, toolbar, and details components for Task 6.
- Preserves: details selection is separate from preview selection.

- [ ] **Step 1: Implement the pure gallery selector**

Create `filter-generations.ts`:

```ts
import type {
  GenerationCategory,
  ReleaseHistoryItem,
} from "../../../../src/shared/contracts";

export type GenerationStatusFilter = "working" | "failed";
export type GenerationCategoryFilter = "all" | GenerationCategory;

export interface GenerationFilters {
  query: string;
  status: GenerationStatusFilter;
  category: GenerationCategoryFilter;
}

export const DEFAULT_GENERATION_FILTERS: GenerationFilters = {
  query: "",
  status: "working",
  category: "all",
};

export function filterGenerations(
  items: ReleaseHistoryItem[],
  filters: GenerationFilters,
): ReleaseHistoryItem[] {
  const query = filters.query.trim().toLocaleLowerCase();
  return items
    .filter((item) => filters.status === "working"
      ? item.status === "published"
      : item.status === "published_error")
    .filter((item) => filters.category === "all" || item.category === filters.category)
    .filter((item) => !query || `${item.title}\n${item.prompt}`
      .toLocaleLowerCase().includes(query))
    .toSorted((left, right) =>
      Date.parse(right.publishedAt) - Date.parse(left.publishedAt));
}
```

- [ ] **Step 2: Implement thumbnail, card, details, and toolbar contracts**

`GenerationThumbnail` accepts `{ item, large?: boolean }`, renders `<img src={thumbnailUrl} alt="" />` only for ready state, resets local load failure when URL changes, and otherwise renders these visible labels:

```ts
pending: "Capturing preview"
failed: "Preview unavailable"
unavailable: "Generation expired"
```

An unexpected `<img onError>` uses `Preview unavailable` without changing generation status.

`GenerationCard` accepts:

```ts
interface Props {
  item: ReleaseHistoryItem;
  selected: boolean;
  onSelect: (item: ReleaseHistoryItem) => void;
  onFocus: () => void;
}
```

It is always a button, including for expired releases, because expired metadata remains inspectable. Set `data-release-id`, `aria-pressed`, and an accessible label containing title plus `Current`, `Failed`, or `Unavailable` when applicable. Render title, category label, `<time dateTime>`, and badges; do not render the full prompt on the card.

`GenerationDetails` accepts:

```ts
interface Props {
  item: ReleaseHistoryItem;
  headingRef: RefObject<HTMLHeadingElement | null>;
  onClose: () => void;
  onView: (item: ReleaseHistoryItem) => void;
}
```

It renders the complete prompt as text and shows `View generation` only when `item.available`. Its close button says `Back to gallery`, and the unavailable explanation is `This generation's retained files have expired, but its prompt and publication details remain available.`

`GenerationToolbar` receives controlled `filters` and `onChange`. Give the search an explicit `Search generations` label; use radio buttons for Working/Failed and category buttons with `aria-pressed` for All plus the five fixed categories.

- [ ] **Step 3: Add selector and presentation tests**

`filter-generations.test.ts` must assert:

- default filters exclude `published_error`;
- Failed excludes working items;
- title and prompt-only text both match case-insensitively;
- category combines with status and query through AND;
- input remains unmodified and output is newest first.

`GenerationCard.test.tsx` must assert pending/failed/unavailable screenshot labels are distinct from a failed generation badge, expired cards still open details, and the accessible name contains status.

`GenerationDetails.test.tsx` must assert the full prompt is visible as text, unavailable releases have no View action, and clicking View emits the exact item once without navigating by itself.

- [ ] **Step 4: Verify and commit presentation units**

Run:

```powershell
npm run typecheck:client
npm run test:client -- --run client/src/components/generations/filter-generations.test.ts client/src/components/generations/GenerationCard.test.tsx client/src/components/generations/GenerationDetails.test.tsx
```

Expected: client typecheck and all focused component tests pass.

Commit:

```powershell
git add client/src/components/generations
git commit -m "feat: add generation gallery components"
```

---

### Task 6: Replace the drawer with the accessible archive workspace

**Files:**
- Create: `client/src/components/generations/GenerationGrid.tsx`
- Create: `client/src/components/generations/GenerationWorkspace.tsx`
- Create: `client/src/components/generations/GenerationWorkspace.test.tsx`
- Modify: `client/src/App.tsx`
- Modify: `client/src/App.test.tsx`
- Modify: `client/src/components/AppHeader.tsx`
- Modify: `client/src/styles/global.css`
- Delete: `client/src/components/GenerationPanel.tsx`
- Delete: `client/src/components/GenerationRow.tsx`
- Delete: `client/src/components/GenerationPanel.test.tsx`

**Interfaces:**
- Consumes: Task 5 filters and presentation components.
- Produces: `GenerationWorkspace` with controlled open/close/view props.
- Preserves: `App` owns `usePreviewSelection`; the workspace owns only gallery details.

- [ ] **Step 1: Build grid focus recovery and empty states**

`GenerationGrid` accepts visible items, selected release ID, loading/error flags, and select callback. Adapt the existing `GenerationPanel` release-ID focus recovery into the grid: retain `{ releaseId, index }`, refocus the same card after refresh, otherwise choose the nearest DOM index, and never reclaim focus after it deliberately leaves the grid.

Use these exact empty-state priorities:

```ts
if (loading && allItemsCount === 0) return "Loading generations…";
if (allItemsCount === 0 && status === "working") return "No working generations yet.";
if (allItemsCount === 0) return "No failed generations yet.";
return "No generations match these filters.";
```

When stale items are visible with a refresh error, retain the grid and render the error in `role="status"` after it.

- [ ] **Step 2: Build the modal-like workspace state and focus behavior**

Create `GenerationWorkspace.tsx` with this interface:

```ts
interface Props {
  open: boolean;
  items: ReleaseHistoryItem[];
  loading: boolean;
  error?: string;
  previewReleaseId?: string;
  onClose: (reason: "button" | "escape") => void;
  onView: (item: ReleaseHistoryItem) => void;
}
```

Keep filter state inside the mounted component so closing/reopening during one page session preserves it. Return `null` while closed without resetting state. Derive visible items with `filterGenerations` and clear the details release ID when it is no longer visible.

Pass `previewReleaseId` to `GenerationGrid` as the card `selected` value so reopening the archive while an older release is pinned identifies that card. Keep the separate details release ID private to the workspace; opening details still does not change preview selection.

Render:

```tsx
<section
  id="generation-archive"
  className="generation-workspace"
  role="dialog"
  aria-modal="true"
  aria-labelledby="generation-workspace-title"
>
  <header className="generation-workspace-header">
    <div>
      <p className="panel-kicker">The shared timeline</p>
      <h2 id="generation-workspace-title" ref={headingRef} tabIndex={-1}>
        Explore generations
      </h2>
      <p>{visible.length} {visible.length === 1 ? "result" : "results"}</p>
    </div>
    <button aria-label="Close archive" onClick={() => onClose("button")}>×</button>
  </header>
  <GenerationToolbar filters={filters} onChange={setFilters} />
  {detailsItem ? <GenerationDetails ... /> : <GenerationGrid ... />}
</section>
```

On first open, focus the heading. Add a document key handler while open: Escape calls `onClose("escape")`; Tab/Shift+Tab cycles between visible enabled buttons, inputs, and `[tabindex]:not([tabindex="-1"])` inside the workspace. Closing details focuses its source card by `data-release-id`. Changing to details focuses the details heading.

- [ ] **Step 3: Integrate deliberate preview selection in App**

Replace `GenerationPanel` with `GenerationWorkspace`. Remove `historyClose`. Keep `closeHistory` focus restoration. Change the view callback to:

```tsx
onView={(item) => {
  setHistoryOpen(false);
  select(item);
  setPreviewFocusRequest((request) => request + 1);
}}
```

Opening a card must not call `select`.

In `AppHeader`, add `aria-controls="generation-archive"` and change the visible label from `History` to `Archive`. Keep the queue information and existing toggle button identity.

- [ ] **Step 4: Replace drawer CSS with the responsive workspace design**

Remove `.history-panel`, `.history-list`, `.history-item`, and marker-specific rules. Add focused workspace styles using existing color variables:

```css
.generation-workspace{position:fixed;inset:clamp(.5rem,2vw,1.5rem);z-index:40;display:grid;grid-template-rows:auto auto minmax(0,1fr);overflow:hidden;border:1px solid rgba(255,255,255,.14);border-radius:1.4rem;background:rgba(15,19,17,.97);box-shadow:0 2rem 7rem rgba(0,0,0,.6);backdrop-filter:blur(24px)}
.generation-workspace-header{display:flex;align-items:flex-start;justify-content:space-between;gap:1rem;padding:clamp(1rem,2.5vw,2rem);border-bottom:1px solid var(--line)}
.generation-toolbar{display:flex;flex-wrap:wrap;align-items:end;gap:.8rem;padding:1rem clamp(1rem,2.5vw,2rem);border-bottom:1px solid var(--line)}
.generation-search{flex:1 1 18rem}.generation-search input{width:100%;min-height:2.7rem;border:1px solid var(--line);border-radius:.75rem;background:#171b19;color:var(--text);padding:.65rem .8rem}
.generation-filter-group{display:flex;flex-wrap:wrap;gap:.4rem}.generation-filter{border:1px solid var(--line);border-radius:999px;background:transparent;color:var(--muted);padding:.55rem .75rem}.generation-filter[aria-pressed="true"],.generation-filter:has(input:checked){border-color:var(--acid);color:var(--acid);background:rgba(216,255,113,.08)}
.generation-results{overflow:auto;padding:clamp(1rem,2.5vw,2rem)}
.generation-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(min(16rem,100%),1fr));gap:1rem}
.generation-card{display:grid;gap:.8rem;padding:.7rem;border:1px solid rgba(255,255,255,.1);border-radius:1rem;background:#171b19;color:inherit;text-align:left}.generation-card:hover,.generation-card:focus-visible,.generation-card[aria-pressed="true"]{border-color:rgba(216,255,113,.55);background:#1d231f}
.generation-thumbnail{display:grid;place-items:center;aspect-ratio:16/10;overflow:hidden;border-radius:.7rem;background:linear-gradient(145deg,#222b26,#121513);color:var(--muted);font:.7rem/1.4 "DM Mono",monospace;text-transform:uppercase}.generation-thumbnail img{width:100%;height:100%;object-fit:cover}.generation-thumbnail.is-large{width:100%}
.generation-card-copy{display:grid;gap:.45rem}.generation-card-title{margin:0;font-size:1rem}.generation-card-meta,.generation-badges{display:flex;align-items:center;flex-wrap:wrap;gap:.5rem;color:var(--muted);font:.65rem/1.3 "DM Mono",monospace;text-transform:uppercase}
.generation-badge{border:1px solid currentColor;border-radius:999px;padding:.2rem .45rem}.generation-badge[data-kind="failed"]{color:#ff7b73}.generation-badge[data-kind="current"]{color:var(--acid)}
.generation-details{overflow:auto;display:grid;grid-template-columns:minmax(0,1.25fr) minmax(18rem,.75fr);gap:clamp(1rem,3vw,2.5rem);padding:clamp(1rem,2.5vw,2rem)}
.generation-details-copy{display:flex;flex-direction:column;align-items:flex-start;gap:1rem}.generation-prompt{white-space:pre-wrap;overflow-wrap:anywhere;color:#d5ddd8;line-height:1.65}.generation-view{border:0;border-radius:.75rem;background:var(--acid);color:#121514;padding:.75rem 1rem;font-weight:700}
@media(max-width:720px){.generation-workspace{inset:.4rem;border-radius:1rem}.generation-details{grid-template-columns:1fr}.generation-grid{grid-template-columns:1fr}.generation-toolbar{align-items:stretch}.generation-search{flex-basis:100%}}
@media(prefers-reduced-motion:reduce){.generation-workspace,.generation-card{transition:none!important}}
```

Use the actual existing variable names from the top of `global.css`; if `--text` or `--muted` is not present, use the existing literal foreground colors rather than adding a second token system.

- [ ] **Step 5: Replace panel tests with workspace and App behavior tests**

`GenerationWorkspace.test.tsx` must cover:

- default Working state and newest-first card order;
- Failed and each category control;
- title and prompt search;
- details opening without firing `onView`;
- explicit View firing once and unavailable details omitting it;
- filters persisting across `open=false` then `open=true`;
- filtered-out details closing;
- first-open focus, Tab trap, Escape close, details focus, Back-to-gallery focus;
- same-release and nearest-card focus recovery after refreshed items;
- stale data remaining visible with an error message;
- loading, no-working, no-failed, and no-match empty states.

Update `App.test.tsx` helpers so every history item includes title/category/thumbnail state. Replace old panel selectors with Archive/workspace selectors and assert the iframe URL remains live after card selection, then changes only after `View generation`.

- [ ] **Step 6: Verify and commit the complete workspace**

Run:

```powershell
npm run typecheck
npm run test:client -- --run client/src/components/generations/GenerationWorkspace.test.tsx client/src/App.test.tsx client/src/hooks/useGenerationHistory.test.tsx client/src/hooks/usePreviewSelection.test.tsx
npm run build
```

Expected: all commands exit 0; no old `GenerationPanel` or `.history-panel` imports/selectors remain.

Commit:

```powershell
git add client/src/App.tsx client/src/App.test.tsx client/src/components/AppHeader.tsx client/src/components/generations client/src/styles/global.css
git rm client/src/components/GenerationPanel.tsx client/src/components/GenerationRow.tsx client/src/components/GenerationPanel.test.tsx
git commit -m "feat: add generation archive workspace"
```

---

### Task 7: Package Chromium, update smoke coverage, and document operations

**Files:**
- Modify: `deploy/Dockerfile`
- Modify: `deploy/compose.yaml`
- Modify: `scripts/history-smoke.mjs`
- Modify: `scripts/smoke.mjs`
- Modify: `README.md`

**Interfaces:**
- Consumes: the runtime `playwright` dependency and archive workspace from Tasks 4-6.
- Produces: a production image with pinned Chromium available to the unprivileged app user.
- Produces: acceptance coverage proving publication precedes screenshot readiness.

- [ ] **Step 1: Install pinned Chromium in the runtime image**

In the runtime stage of `deploy/Dockerfile`, set a shared browser path and install after production dependencies:

```dockerfile
ENV NODE_ENV=production
ENV PLAYWRIGHT_BROWSERS_PATH=/ms-playwright

WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev \
  && npx playwright install --with-deps chromium \
  && chmod -R a+rX /ms-playwright \
  && npm cache clean --force \
  && rm -rf /var/lib/apt/lists/*
```

Keep `USER node`, the read-only root filesystem, dropped capabilities, and `no-new-privileges` unchanged. In `deploy/compose.yaml`, add:

```yaml
    shm_size: 256mb
```

Do not mount a persistent browser profile.

- [ ] **Step 2: Extend history smoke for enriched metadata and degraded thumbnails**

Update all constructed `Publisher` and `createControlServer` instances for the new archive dependencies. Add assertions that `/api/history` returns `title`, `category`, and one of the four thumbnail states for every item; ready thumbnails return JPEG + immutable headers; pending/missing thumbnails return non-cacheable 404; and `/.archive/manifest.json` is unavailable from generated-site servers.

Use a fake thumbnail capture in smoke setup rather than relying on rendering for backend contract checks. Delay the fake with a controlled promise, publish/select the release first, assert its live HTML is already served, then release the promise and assert history transitions from `pending` to `ready` after a state event/history refresh.

- [ ] **Step 3: Update the production UI smoke journey**

In `scripts/smoke.mjs`, replace old History selectors with:

```js
const archiveToggle = page.getByRole("button", { name: /Archive/ });
await archiveToggle.click();
const workspace = page.getByRole("dialog", { name: "Explore generations" });
const heading = workspace.getByRole("heading", { name: "Explore generations" });
assert.equal(
  await heading.evaluate((element) => element === document.activeElement),
  true,
  "Opening the archive should focus its heading.",
);
```

Assert Escape and Close archive restore toggle focus. Reopen, choose a non-current available card, assert the iframe is still live, click `View generation` in details, assert the iframe switches to the history origin, then verify `Back to live` returns to the newest live release. Add one search assertion and one Failed-filter assertion.

- [ ] **Step 4: Document the runtime and archive behavior**

Update `README.md`:

- change the MVP/archive description from prompt rows to searchable screenshot cards;
- show `.archive/manifest.json` and `.archive/thumbnail.jpg` under retained releases in the runtime tree, clearly noting they are not generated-site routes;
- document AI titles, the five fixed categories, Working/Failed filters, title/prompt search, explicit details/View behavior, and legacy fallback;
- add `GET /api/history/:releaseId/thumbnail` to the HTTP surface;
- state that production includes pinned Chromium, capture is single-concurrency and asynchronous, and missing Chromium degrades to placeholders without stopping publication;
- keep the existing verification command order unchanged.

- [ ] **Step 5: Run the complete local verification gate**

Run in order:

```powershell
npm run typecheck
npm test
npm run build
npm run smoke:history
npm run smoke
```

Expected:

- typecheck, all Vitest suites, and both builds exit 0;
- history smoke confirms manifest secrecy, enriched metadata, thumbnail transitions, archive cookie isolation, expiry, and pruning;
- main smoke confirms the workspace focus journey, details-before-view behavior, archived preview pinning, FIFO publication, and return to live.

- [ ] **Step 6: Build and inspect the production container**

Run:

```powershell
docker compose --env-file deploy/compose.env.example -f deploy/compose.yaml build app
docker run --rm --entrypoint node build-a-website-together:local -e "const {chromium}=require('playwright'); chromium.launch({headless:true,chromiumSandbox:true}).then(async b=>{console.log('chromium ok');await b.close()})"
```

Expected: image build exits 0 and the one-shot container prints `chromium ok` with Chromium's sandbox enabled. If the sandboxed launch fails, fix the container/runtime sandbox support; do not work around it with `--no-sandbox`. If the example Compose environment lacks machine-specific values, supply the same non-secret values used by the existing local container verification instead of altering production defaults.

- [ ] **Step 7: Commit deployment and acceptance coverage**

```powershell
git add deploy/Dockerfile deploy/compose.yaml scripts/history-smoke.mjs scripts/smoke.mjs README.md
git commit -m "docs: ship generation archive discovery"
```

---

## Final Acceptance Gate

Before requesting review or deployment, verify the final branch diff contains only the approved archive-discovery slice and run:

```powershell
git status --short
git diff --check origin/main...HEAD
npm run typecheck
npm test
npm run build
npm run smoke:history
npm run smoke
```

Expected: no whitespace errors; only the user's pre-existing unrelated file may remain untracked; every verification command exits 0.

Manual browser acceptance:

1. Submit a normal prompt and confirm the generated site becomes live while its card still says `Capturing preview`.
2. Wait for the existing SSE refresh and confirm the card gains a screenshot without reloading the page.
3. Search using words present only in the original prompt.
4. Filter to the returned fixed category.
5. Submit a `[break]` prompt in mock mode and confirm it appears only under Failed by default.
6. Open a card and confirm details do not change the iframe.
7. Choose `View generation`, receive another live publication, and confirm the archived preview remains pinned.
8. Choose `Back to live` and confirm the newest release appears and prompting is restored.
9. Temporarily make Chromium unavailable, restart, and confirm the control plane, queue, publication, live site, and placeholder gallery remain operational.
