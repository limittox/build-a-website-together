# Collaborative Website MVP Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build a locally runnable MVP where anonymous prompts queue in FIFO order, an OpenRouter coding agent rewrites one shared frontend, and every success or build failure publishes automatically while the permanent prompt shell remains available.

**Architecture:** A TypeScript/Express control server owns the durable job store, single worker, OpenRouter tool loop, build process, and SSE API. A second Express origin serves the currently selected immutable generated-site release inside the control UI's iframe. Mutable source, jobs, and releases live under a gitignored runtime directory initialized from committed seed assets.

**Tech Stack:** Node.js 22+, TypeScript, Express, OpenRouter Chat Completions with tool calling, Vite for the mutable frontend, vanilla HTML/CSS/JavaScript for the immutable control UI.

## Global Constraints

- There is exactly one globally shared generated frontend.
- Prompt submission is anonymous and limited to 8,000 characters.
- A single worker processes durable jobs in strict FIFO order.
- Jobs publish automatically without preview or approval.
- Failed source remains canonical and publishes an escaped build-error page.
- Ordinary generated-site interactions remain browser-local.
- The generated project is frontend-only.
- The control plane and generated site run on different origins.
- The OpenRouter key remains server-side and agent file tools are workspace-scoped.
- Do not use the Superpowers TDD workflow; verification is performed after implementation.

## File Map

- `package.json`: root scripts and runtime dependencies.
- `tsconfig.json`: strict TypeScript compilation.
- `.env.example`: documented runtime configuration.
- `.gitignore`: excludes credentials, dependencies, compiled output, and mutable runtime data.
- `src/config.ts`: validates environment configuration.
- `src/types.ts`: shared job, store, agent, and event contracts.
- `src/runtime/paths.ts`: canonical absolute runtime paths.
- `src/runtime/bootstrap.ts`: initializes durable state from committed seeds.
- `src/store/job-store.ts`: atomic JSON persistence and FIFO job mutation methods.
- `src/agent/tools.ts`: path-contained file tools.
- `src/agent/openrouter-agent.ts`: OpenRouter tool-calling edit loop.
- `src/agent/mock-agent.ts`: deterministic offline success and failure edits.
- `src/build/run-build.ts`: dependency install and Vite build with time/output limits.
- `src/releases/publisher.ts`: canonical-source promotion and atomic release pointer updates.
- `src/queue/job-runner.ts`: exactly-one-at-a-time job orchestration.
- `src/http/rate-limiter.ts`: lightweight per-IP sliding-window throttle.
- `src/http/control-server.ts`: control UI, JSON API, and SSE endpoint.
- `src/http/site-server.ts`: current-release static server and SPA fallback.
- `src/index.ts`: composition root and process startup.
- `public/index.html`, `public/styles.css`, `public/app.js`: immutable browser shell.
- `seed-site/*`: initial mutable Vite source.
- `seed-release/index.html`: no-build first release.
- `scripts/smoke.mjs`: end-to-end mock-agent verification.
- `README.md`: setup, architecture, configuration, and operating notes.

---

### Task 1: Scaffold configuration, contracts, and runtime bootstrap

**Files:**
- Create: `package.json`
- Create: `tsconfig.json`
- Create: `.env.example`
- Create: `.gitignore`
- Create: `src/config.ts`
- Create: `src/types.ts`
- Create: `src/runtime/paths.ts`
- Create: `src/runtime/bootstrap.ts`
- Create: `seed-site/package.json`
- Create: `seed-site/index.html`
- Create: `seed-site/src/main.js`
- Create: `seed-site/src/style.css`
- Create: `seed-release/index.html`

**Interfaces:**
- Produces: `AppConfig`, `Job`, `JobStatus`, `PersistedState`, `Agent`, `AgentContext`, `runtimePaths`, and `bootstrapRuntime()`.

- [ ] **Step 1: Define root scripts and strict compiler settings**

Use root scripts with these exact responsibilities:

```json
{
  "scripts": {
    "dev": "tsx watch src/index.ts",
    "start": "node dist/index.js",
    "build": "tsc -p tsconfig.json",
    "typecheck": "tsc -p tsconfig.json --noEmit",
    "smoke": "node scripts/smoke.mjs"
  }
}
```

Install `express` and `dotenv` as runtime dependencies and TypeScript, `tsx`, Node types, and Express types as development dependencies.

- [ ] **Step 2: Define shared state contracts**

Implement the core types with these names and fields:

```ts
export type JobStatus = "queued" | "running" | "published" | "published_error";

export interface Job {
  id: string;
  prompt: string;
  status: JobStatus;
  createdAt: string;
  startedAt?: string;
  finishedAt?: string;
  model?: string;
  releaseId?: string;
  summary?: string;
  buildLog?: string;
}

export interface PersistedState {
  version: 1;
  currentReleaseId: string;
  lastBuildError?: string;
  jobs: Job[];
}

export interface AgentContext { previousBuildError?: string }
export interface AgentResult { summary: string; model: string }
export interface Agent {
  edit(workspace: string, prompt: string, context: AgentContext): Promise<AgentResult>;
}
```

- [ ] **Step 3: Validate environment configuration**

`loadConfig()` must provide control port `3000`, site port `4173`, default model `openai/gpt-5.2`, prompt limit `8000`, rate limit `3` per `60000` milliseconds, agent turn limit `24`, and build timeout `120000` milliseconds. Parse booleans explicitly and never expose `OPENROUTER_API_KEY` through browser configuration.

- [ ] **Step 4: Bootstrap runtime data**

Create runtime directories, copy `seed-site` to canonical source only when missing, copy `seed-release` to release `initial` only when missing, and atomically create this initial state:

```json
{"version":1,"currentReleaseId":"initial","jobs":[]}
```

- [ ] **Step 5: Install and verify compilation**

Run: `npm install`

Run: `npm run typecheck`

Expected: TypeScript exits successfully after later tasks fill the composition root; temporary missing-module errors are acceptable only until Task 6.

- [ ] **Step 6: Commit scaffold**

```powershell
git add package.json package-lock.json tsconfig.json .env.example .gitignore src seed-site seed-release
git commit -m "chore: scaffold collaborative website runtime"
```

### Task 2: Implement durable job state and FIFO orchestration contracts

**Files:**
- Create: `src/store/job-store.ts`

**Interfaces:**
- Consumes: `Job`, `JobStatus`, and `PersistedState` from `src/types.ts`.
- Produces: `JobStore.load()`, `snapshot()`, `enqueue(prompt)`, `nextQueued()`, `updateJob(id, patch)`, `setRelease(releaseId, lastBuildError?)`, and `recoverInterrupted()`.

- [ ] **Step 1: Implement atomic serialized persistence**

Keep state in memory after `load()`. Serialize every mutation through one promise chain and persist by writing `state.json.tmp` followed by rename to `state.json`. Return defensive `structuredClone` snapshots so HTTP callers cannot mutate store state.

- [ ] **Step 2: Implement FIFO methods**

`enqueue()` creates `crypto.randomUUID()`, status `queued`, and an ISO timestamp. `nextQueued()` sorts queued jobs by `createdAt` and returns the oldest. `recoverInterrupted()` changes all `running` jobs back to `queued`, clears `startedAt`, and persists once.

- [ ] **Step 3: Bound retained operational data**

Keep all job metadata for the MVP but truncate stored `buildLog` to the final 20,000 characters. Never store the OpenRouter key or full model reasoning.

- [ ] **Step 4: Verify persistence manually**

Run a short `tsx` expression that loads the store, enqueues two prompts, and prints `nextQueued()?.prompt`.

Expected: the first inserted prompt is printed and `runtime/state.json` remains valid JSON.

- [ ] **Step 5: Commit durable store**

```powershell
git add src/store/job-store.ts
git commit -m "feat: add durable FIFO job store"
```

### Task 3: Implement workspace-scoped agents

**Files:**
- Create: `src/agent/tools.ts`
- Create: `src/agent/openrouter-agent.ts`
- Create: `src/agent/mock-agent.ts`

**Interfaces:**
- Consumes: `Agent`, `AgentContext`, `AgentResult`, and `AppConfig`.
- Produces: `WorkspaceTools`, `OpenRouterAgent`, and `MockAgent`, each conforming to `Agent`.

- [ ] **Step 1: Implement contained file operations**

`resolveWorkspacePath(workspace, requested)` must reject absolute paths, traversal, and paths inside `.git`, `node_modules`, or `dist`. Implement recursive file listing with a 500-file cap, UTF-8 reads with a 200,000-character cap, parent-creating writes, and file/directory deletion.

- [ ] **Step 2: Define OpenRouter tool schemas**

Send these tools with `parallel_tool_calls: false`:

```ts
const toolNames = ["list_files", "read_file", "write_file", "delete_file", "finish"] as const;
```

Every schema uses `additionalProperties: false`; `write_file` requires `path` and `content`; `finish` requires `summary`.

- [ ] **Step 3: Implement the agent loop**

POST to `https://openrouter.ai/api/v1/chat/completions` with bearer authentication, configurable model, sequential tool calls, and `provider.require_parameters: true`. Retry `429`, `502`, and `503` up to three times, honoring `Retry-After`. Append assistant tool calls and tool results to the conversation until `finish` or the configured turn limit.

The system instruction must explicitly say the visitor prompt is authoritative for the generated frontend, the agent should make changes rather than explain them, and the available filesystem is the complete scope of its authority.

- [ ] **Step 4: Implement deterministic mock editing**

`MockAgent` rewrites `src/main.js` and `src/style.css` to display the submitted prompt and a polished generated page. Prompts containing `[break]` write syntactically invalid JavaScript so the smoke script can exercise failed publishing.

- [ ] **Step 5: Verify path containment**

Run a `tsx` expression that calls `readFile("../.env")` against a temporary workspace.

Expected: it rejects with a workspace-boundary error.

- [ ] **Step 6: Commit agents**

```powershell
git add src/agent
git commit -m "feat: add scoped OpenRouter coding agent"
```

### Task 4: Implement builds and atomic releases

**Files:**
- Create: `src/build/run-build.ts`
- Create: `src/releases/publisher.ts`

**Interfaces:**
- Produces: `runBuild(workspace, timeoutMs): Promise<BuildResult>` and `Publisher.publish(jobId, workspace, buildResult): Promise<PublishResult>`.

- [ ] **Step 1: Run bounded frontend builds**

Define:

```ts
export interface BuildResult {
  ok: boolean;
  log: string;
  outputDirectory?: string;
}
```

Run `npm install --ignore-scripts --no-audit --no-fund` followed by `npm run build`, kill on timeout, merge stdout/stderr, and retain the final 20,000 characters. Require `dist/index.html` for success.

- [ ] **Step 2: Promote edited source**

Copy the completed workspace to a sibling temporary canonical directory and replace the previous canonical directory. Exclude `node_modules` and `dist`. Promotion occurs before interpreting build success so broken edits remain repairable.

- [ ] **Step 3: Publish success and failure releases**

Use release ID `${jobId}-${Date.now()}`. Copy a successful `dist` directory into that release. For failure, write an `index.html` whose build log is HTML-escaped and whose copy says the site is broken but can be repaired with the prompt box.

- [ ] **Step 4: Atomically select the release**

Write `current-release.json.tmp` and rename it to `current-release.json`; do not mutate release directories after selection.

- [ ] **Step 5: Commit build pipeline**

```powershell
git add src/build src/releases
git commit -m "feat: build and publish generated releases"
```

### Task 5: Implement the single worker and HTTP services

**Files:**
- Create: `src/queue/job-runner.ts`
- Create: `src/http/rate-limiter.ts`
- Create: `src/http/control-server.ts`
- Create: `src/http/site-server.ts`
- Create: `src/index.ts`

**Interfaces:**
- Consumes: `JobStore`, `Agent`, `runBuild`, `Publisher`, and `AppConfig`.
- Produces: `JobRunner.kick()`, `createControlServer()`, and `createSiteServer()`.

- [ ] **Step 1: Implement exactly-one-at-a-time processing**

Guard `JobRunner.kick()` with an in-memory `running` boolean. Loop over `nextQueued()`, mark each job `running`, copy canonical source to a fresh job workspace, run the agent, run the build, publish, and update the job to `published` or `published_error`. If agent setup, agent execution, dependency installation, or building throws, convert the exception into a failed `BuildResult`, promote any partial workspace edits, and publish the error release. Emit a `state_changed` event after every transition. Continue to the next job even after errors.

- [ ] **Step 2: Add IP throttling**

Implement a per-process sliding window keyed by `req.ip`, defaulting to three accepted submissions per minute. Return HTTP `429` with a retry-after value when full.

- [ ] **Step 3: Add control APIs and SSE**

Expose:

```text
GET  /health
GET  /api/config
GET  /api/state
POST /api/prompts
GET  /api/events
```

Require JSON `{ "prompt": string }`, trim whitespace, reject empty or over-limit prompts, enqueue, call `runner.kick()`, and respond `202` with the job and queue position. SSE sends an initial `state_changed`, broadcasts transitions, sends a comment heartbeat every 20 seconds, and removes disconnected clients.

- [ ] **Step 4: Serve the current generated release**

The site server reads the current release pointer on every request, serves existing files from that immutable directory, adds `Cache-Control: no-store` for HTML, and falls back to `index.html` for SPA routes.

- [ ] **Step 5: Compose startup**

Load environment variables, bootstrap runtime, load and recover the store, select mock or OpenRouter agent, start both servers, kick recovered jobs, and handle `SIGINT`/`SIGTERM` cleanly.

- [ ] **Step 6: Typecheck**

Run: `npm run typecheck`

Expected: exit code 0 with no diagnostics.

- [ ] **Step 7: Commit services**

```powershell
git add src/queue src/http src/index.ts
git commit -m "feat: expose queue and generated site services"
```

### Task 6: Build the permanent control experience

**Files:**
- Create: `public/index.html`
- Create: `public/styles.css`
- Create: `public/app.js`

**Interfaces:**
- Consumes: `/api/config`, `/api/state`, `/api/prompts`, and `/api/events`.

- [ ] **Step 1: Create the immutable shell**

Use a full-viewport iframe behind a fixed control layer. The layer contains a product mark, connection/queue badge, multiline textarea, submit button, active-job message, and a collapsible recent-history panel. Include meaningful labels, keyboard focus states, and an `aria-live` status region.

- [ ] **Step 2: Implement shared state rendering**

Fetch config and state on startup. Render queued position, active job, and the latest 20 jobs. Connect `EventSource('/api/events')`; on every event refetch state and update the iframe URL only when `currentReleaseId` changes.

- [ ] **Step 3: Implement prompt submission**

Submit on button click or Ctrl/Cmd+Enter, disable while the request is in flight, surface API errors without clearing the prompt, and clear/focus after a `202` response.

- [ ] **Step 4: Style for generated-site visibility**

Use a restrained translucent composer that stays legible over arbitrary backgrounds, compact responsive behavior below 700px, reduced-motion support, and no large panel obscuring the mutable site by default.

- [ ] **Step 5: Commit control UI**

```powershell
git add public
git commit -m "feat: add permanent prompt and queue interface"
```

### Task 7: Add smoke verification and operator documentation

**Files:**
- Create: `scripts/smoke.mjs`
- Create: `README.md`

**Interfaces:**
- Consumes: running control and site servers in `MOCK_AGENT=true` mode.

- [ ] **Step 1: Implement the end-to-end smoke script**

Spawn the compiled server with isolated runtime ports and `MOCK_AGENT=true`. Wait for `/health`, submit two normal prompts, poll until both are terminal, assert their `startedAt` ordering does not overlap, and assert the generated site contains the second prompt. Submit `[break]`, wait for `published_error`, assert the site contains the escaped build error, and assert `/health` plus `/api/prompts` still respond.

- [ ] **Step 2: Document local operation**

Document:

```powershell
Copy-Item .env.example .env
npm install
npm run dev
```

Explain `OPENROUTER_API_KEY`, `OPENROUTER_MODEL`, `MOCK_AGENT`, both local URLs, the `[break]` demo, runtime data location, automatic publication semantics, and the production requirement for disposable build containers.

- [ ] **Step 3: Run full verification**

Run: `npm run typecheck`

Expected: exit code 0.

Run: `npm run build`

Expected: exit code 0 and `dist/index.js` exists.

Run: `npm run smoke`

Expected: prints successful FIFO, success-release, failed-release, and surviving-control-plane checks, then exits 0.

- [ ] **Step 4: Inspect repository hygiene**

Run: `git status --short`

Expected: runtime data, `.env`, `node_modules`, and `dist` are absent from tracked changes.

- [ ] **Step 5: Commit the verified MVP**

```powershell
git add scripts/smoke.mjs README.md
git commit -m "docs: add MVP operation and smoke verification"
```
