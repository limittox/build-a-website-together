# React and TypeScript Control Interface Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the permanent vanilla JavaScript control interface with a typed React client while preserving queueing, automatic publication, Generation Archive behavior, visual design, accessibility, and generated-site isolation.

**Architecture:** Build a Vite React client beside the existing `public/` interface, share browser-safe API contracts with Express, and keep the server authoritative through typed HTTP calls and SSE reconciliation. Switch Express and Docker to `dist/client` only after component, smoke, production-build, and manual acceptance checks pass.

**Tech Stack:** Node.js 22, TypeScript, React, React DOM, Vite, Express 5, Vitest, React Testing Library, `user-event`, jsdom, Playwright, Docker Compose, Caddy.

## Global Constraints

- React owns only the permanent control interface; generated websites remain arbitrary frontend code inside the existing cross-origin iframe.
- Express remains the source of truth for configuration, queue state, prompt acceptance, history, SSE events, and static delivery.
- Preserve the current appearance, responsive layout, copy, FIFO behavior, automatic publication, archive origin, archive cookie behavior, and release retention.
- Keep `/api/config`, `/api/state`, `/api/history`, `/api/prompts`, and `/api/events` backward-compatible until the atomic static-root cutover.
- Do not add Redux, React Router, context-based global state, a component library, a CSS framework, authentication, accounts, billing, or unrelated product features.
- Keep OpenRouter credentials and all server-only configuration out of client source and built client assets.
- Configuration, queue state, history, prompt submission, SSE, generated-site, and unexpected React failures must remain isolated as described in the design.
- Preserve Ctrl+Enter/Command+Enter submission, Escape-to-close, focus restoration, history focus preservation, preview pinning, prompt disabling during preview, and return-to-newest-live behavior.
- Per the user's explicit instruction, do not invoke the Superpowers TDD skill or use a test-first loop. Implement each focused unit first, then add and run its regression tests before committing.
- Do not change production static delivery away from `public/` until Task 7.

## File Structure

- Create `client/index.html`: Vite HTML shell with the existing document metadata and font resources.
- Create `client/vite.config.ts`: React plugin, client output, API proxy, and Vitest configuration.
- Create `client/tsconfig.json`: strict browser/JSX TypeScript configuration.
- Create `client/src/main.tsx`: React root and global stylesheet import.
- Create `client/src/App.tsx`: client composition, resource coordination, iframe selection, and feature-level errors.
- Create `client/src/api/control-api.ts`: typed HTTP requests and normalized API failures.
- Create `client/src/hooks/useQueueEvents.ts`: EventSource lifecycle and connection state.
- Create `client/src/hooks/useGenerationHistory.ts`: history loading, deduplication, retained data, and retry state.
- Create `client/src/hooks/usePreviewSelection.ts`: selected archived generation and refreshed metadata synchronization.
- Create `client/src/components/AppHeader.tsx`: brand and Generation Archive toggle.
- Create `client/src/components/QueueStatus.tsx`: connection, running, queued, and idle presentation.
- Create `client/src/components/GeneratedSiteFrame.tsx`: isolated live/archive iframe.
- Create `client/src/components/PromptComposer.tsx`: prompt draft, autosize, shortcut, submission, and status message.
- Create `client/src/components/GenerationPanel.tsx`: archive panel, Escape behavior, and focus recovery.
- Create `client/src/components/GenerationRow.tsx`: available/current/selected/expired generation semantics.
- Create `client/src/components/PreviewBanner.tsx`: selected-generation context and return-live action.
- Create `client/src/components/ControlPlaneErrorBoundary.tsx`: last-resort React recovery screen.
- Create `client/src/styles/global.css`: migrated existing styles plus recovery-state styles.
- Create `client/src/test/setup.ts`: shared Vitest DOM cleanup.
- Create focused `*.test.ts` and `*.test.tsx` files beside the unit they cover.
- Create `src/shared/contracts.ts`: browser-safe request, response, job, history, and SSE types.
- Modify `src/types.ts`: retain server-only types while consuming and re-exporting shared types.
- Modify `src/http/control-server.ts`: type responses, then serve `dist/client` at cutover.
- Modify `package.json` and `package-lock.json`: client dependencies and build/dev/test scripts.
- Modify `tsconfig.json`: emit the server to `dist/server`.
- Modify `scripts/smoke.mjs`: new server output path, production client checks, and Playwright critical journey.
- Modify `scripts/history-smoke.mjs`: import server modules from `dist/server`.
- Delete `scripts/history-ui-smoke.mjs` after equivalent React and Playwright coverage exists.
- Modify `deploy/Dockerfile`: build/copy both artifacts and start `dist/server/index.js`.
- Modify `README.md`: React/Vite development, testing, build output, and deployment notes.
- Delete `public/index.html`, `public/app.js`, and `public/styles.css` only in the cutover task.

---

### Task 1: Add the parallel React/Vite toolchain

**Files:**
- Modify: `package.json`
- Modify: `package-lock.json`
- Modify: `tsconfig.json`
- Modify: `scripts/smoke.mjs`
- Modify: `scripts/history-smoke.mjs`
- Create: `client/index.html`
- Create: `client/tsconfig.json`
- Create: `client/vite.config.ts`
- Create: `client/src/main.tsx`
- Create: `client/src/App.tsx`
- Create: `client/src/test/setup.ts`
- Create: `client/src/App.test.tsx`

**Interfaces:**
- Produces: `npm run dev:server`, `dev:client`, `dev`, `build:server`, `build:client`, `build`, `typecheck:server`, `typecheck:client`, `typecheck`, `test`, and `test:watch`.
- Produces: server output under `dist/server` and client output under `dist/client`.
- Preserves: Express static delivery from `public/` during Tasks 1-6.

- [ ] **Step 1: Install the approved runtime and development dependencies**

Run:

```powershell
npm install react react-dom
npm install --save-dev @types/react @types/react-dom @vitejs/plugin-react vite vitest jsdom @testing-library/react @testing-library/jest-dom @testing-library/user-event concurrently @playwright/test
```

Expected: `package.json` and `package-lock.json` contain the new dependencies and `npm audit` completes without an install failure.

- [ ] **Step 2: Replace the package scripts with split server/client commands**

Keep the package metadata and dependencies installed in Step 1, and use this exact scripts object:

```json
{
  "scripts": {
    "dev": "concurrently --kill-others-on-fail --names server,client \"npm:dev:server\" \"npm:dev:client\"",
    "dev:server": "tsx watch src/index.ts",
    "dev:client": "vite --config client/vite.config.ts",
    "start": "node dist/server/index.js",
    "build": "npm run build:server && npm run build:client",
    "build:server": "tsc -p tsconfig.json",
    "build:client": "vite build --config client/vite.config.ts",
    "typecheck": "npm run typecheck:server && npm run typecheck:client",
    "typecheck:server": "tsc -p tsconfig.json --noEmit",
    "typecheck:client": "tsc -p client/tsconfig.json",
    "test": "vitest run --config client/vite.config.ts",
    "test:watch": "vitest --config client/vite.config.ts",
    "smoke": "node scripts/smoke.mjs",
    "smoke:history": "node scripts/history-smoke.mjs && node scripts/history-ui-smoke.mjs"
  }
}
```

- [ ] **Step 3: Configure server and client TypeScript/build output**

Change only `outDir` in the existing strict root `tsconfig.json`:

```json
"outDir": "dist/server"
```

Create `client/tsconfig.json`:

```json
{
  "compilerOptions": {
    "target": "ES2023",
    "lib": ["ES2023", "DOM", "DOM.Iterable"],
    "module": "ESNext",
    "moduleResolution": "Bundler",
    "jsx": "react-jsx",
    "strict": true,
    "noUncheckedIndexedAccess": true,
    "exactOptionalPropertyTypes": true,
    "allowImportingTsExtensions": true,
    "noEmit": true,
    "skipLibCheck": true,
    "types": ["vite/client", "vitest/globals", "node"]
  },
  "include": ["src", "vite.config.ts", "../src/shared/contracts.ts"]
}
```

Create `client/vite.config.ts`:

```ts
import { fileURLToPath } from "node:url";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";

export default defineConfig({
  root: fileURLToPath(new URL(".", import.meta.url)),
  plugins: [react()],
  build: {
    outDir: fileURLToPath(new URL("../dist/client", import.meta.url)),
    emptyOutDir: true,
  },
  server: {
    port: 5_173,
    proxy: {
      "/api": {
        target: "http://127.0.0.1:3000",
        changeOrigin: true,
      },
    },
  },
  test: {
    environment: "jsdom",
    setupFiles: ["./src/test/setup.ts"],
    include: ["src/**/*.test.{ts,tsx}"],
  },
});
```

- [ ] **Step 4: Add the Vite HTML shell and temporary React mount**

Create `client/index.html`:

```html
<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <meta name="theme-color" content="#121514" />
    <meta
      name="description"
      content="One website, continuously rewritten by whoever prompts it next."
    />
    <title>Build a Website Together</title>
    <link rel="preconnect" href="https://fonts.googleapis.com" />
    <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin />
    <link
      href="https://fonts.googleapis.com/css2?family=DM+Mono:wght@400;500&family=Manrope:wght@400;500;600;700&display=swap"
      rel="stylesheet"
    />
  </head>
  <body>
    <div id="root"></div>
    <script type="module" src="/src/main.tsx"></script>
  </body>
</html>
```

Create `client/src/main.tsx`:

```tsx
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";

const root = document.querySelector<HTMLDivElement>("#root");
if (!root) throw new Error("The control interface root is missing.");

createRoot(root).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
```

Create `client/src/App.tsx`:

```tsx
export function App() {
  return <main aria-label="Build a Website Together">React control interface</main>;
}
```

Create `client/src/test/setup.ts`:

```ts
import "@testing-library/jest-dom/vitest";
import { cleanup } from "@testing-library/react";
import { afterEach, vi } from "vitest";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
```

- [ ] **Step 5: Add and run the initial client regression test**

Create `client/src/App.test.tsx`:

```tsx
import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { App } from "./App";

describe("App", () => {
  it("mounts the permanent control interface", () => {
    render(<App />);
    expect(screen.getByRole("main", { name: "Build a Website Together" }))
      .toHaveTextContent("React control interface");
  });
});
```

Update compiled server imports in both smoke scripts. In `scripts/smoke.mjs`, replace the `runBuild` import path with `../dist/server/build/run-build.js` and replace only the spawned program argument `dist/index.js` with `dist/server/index.js`; retain its complete existing `cwd`, `env`, `windowsHide`, and `stdio` options. In `scripts/history-smoke.mjs`, make these replacements:

```js
const { createControlServer } = await import("../dist/server/http/control-server.js");
const { createSiteServer } = await import("../dist/server/http/site-server.js");
const { ReleaseCatalog } = await import("../dist/server/releases/release-catalog.js");
const { JobStore } = await import("../dist/server/store/job-store.js");
```

Run:

```powershell
npm run typecheck
npm test
npm run build
npm run smoke:history
```

Expected: all commands exit 0; `dist/server/index.js` and `dist/client/index.html` exist; the old `public/` interface is still what Express serves.

- [ ] **Step 6: Commit the parallel toolchain**

```powershell
git add package.json package-lock.json tsconfig.json client scripts/smoke.mjs scripts/history-smoke.mjs
git commit -m "build: add parallel React client toolchain"
```

---

### Task 2: Add shared contracts and the typed API client

**Files:**
- Create: `src/shared/contracts.ts`
- Modify: `src/types.ts`
- Modify: `src/http/control-server.ts`
- Create: `client/src/api/control-api.ts`
- Create: `client/src/api/control-api.test.ts`

**Interfaces:**
- Produces: `ControlConfigResponse`, `ControlStateResponse`, `PublicJob`, `ReleaseHistoryItem`, `ReleaseHistoryResponse`, `PromptAcceptedResponse`, and `StateChangedEvent`.
- Produces: `getConfig(signal?)`, `getState(signal?)`, `getHistory(signal?)`, and `submitPrompt(prompt, signal?)`.
- Preserves: current endpoint payload fields and status codes.

- [ ] **Step 1: Define browser-safe shared contracts**

Create `src/shared/contracts.ts`:

```ts
export type JobStatus = "queued" | "running" | "published" | "published_error";

export interface PublicJob {
  id: string;
  prompt: string;
  status: JobStatus;
  createdAt: string;
  startedAt?: string;
  finishedAt?: string;
  model?: string;
  releaseId?: string;
  summary?: string;
}

export interface ControlConfigResponse {
  publicSiteUrl: string;
  maxPromptLength: number;
  rateLimitMax: number;
  rateLimitWindowMs: number;
}

export interface ControlStateResponse {
  version: 1;
  currentReleaseId: string;
  lastBuildError?: string;
  jobs: PublicJob[];
}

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

export interface PromptAcceptedResponse {
  job: PublicJob;
  queuePosition: number;
}

export interface StateChangedEvent {
  type: "state_changed";
}
```

- [ ] **Step 2: Separate server-only types and type HTTP responses**

In `src/types.ts`, import `PublicJob`, extend it for persistence, and re-export shared types so current server imports keep working:

```ts
import type { PublicJob } from "./shared/contracts.js";

export type {
  JobStatus,
  ReleaseHistoryItem,
  ReleaseHistoryResponse,
  StateChangedEvent,
} from "./shared/contracts.js";

export interface Job extends PublicJob {
  buildLog?: string;
}
```

Keep the existing persisted-state, agent, build, and publish interfaces below this block. Remove their duplicate `JobStatus`, release-history, and SSE declarations.

In `src/http/control-server.ts`, import response contracts from `../shared/contracts.js` and type each response object before sending it:

```ts
const configResponse = {
  publicSiteUrl: config.publicSiteUrl,
  maxPromptLength: config.maxPromptLength,
  rateLimitMax: config.rateLimitMax,
  rateLimitWindowMs: config.rateLimitWindowMs,
} satisfies ControlConfigResponse;

const stateResponse = { ...state, jobs } satisfies ControlStateResponse;

const historyResponse = {
  currentReleaseId: state.currentReleaseId,
  historySiteUrl: config.historySiteUrl,
  items,
} satisfies ReleaseHistoryResponse;

const promptResponse = { job, queuePosition } satisfies PromptAcceptedResponse;
```

Send those named objects with `response.json(...)`. Do not expose `buildLog` or add fields to the endpoints.

- [ ] **Step 3: Implement one typed API boundary**

Create `client/src/api/control-api.ts`:

```ts
import type {
  ControlConfigResponse,
  ControlStateResponse,
  PromptAcceptedResponse,
  ReleaseHistoryResponse,
} from "../../../src/shared/contracts";

export function errorMessage(
  error: unknown,
  fallback = "The control interface hit an unexpected error.",
): string {
  return error instanceof Error && error.message ? error.message : fallback;
}

async function requestJson<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, init);
  const text = await response.text();
  let payload: unknown;
  try {
    payload = text ? JSON.parse(text) : undefined;
  } catch {
    payload = undefined;
  }

  if (!response.ok) {
    const serverMessage = payload && typeof payload === "object" &&
      "error" in payload && typeof payload.error === "string"
      ? payload.error
      : undefined;
    throw new Error(serverMessage || `Request failed with status ${response.status}.`);
  }
  if (payload === undefined) throw new Error("The server returned an empty response.");
  return payload as T;
}

export function getConfig(signal?: AbortSignal): Promise<ControlConfigResponse> {
  return requestJson("/api/config", { cache: "no-store", signal });
}

export function getState(signal?: AbortSignal): Promise<ControlStateResponse> {
  return requestJson("/api/state", { cache: "no-store", signal });
}

export function getHistory(signal?: AbortSignal): Promise<ReleaseHistoryResponse> {
  return requestJson("/api/history", { cache: "no-store", signal });
}

export function submitPrompt(
  prompt: string,
  signal?: AbortSignal,
): Promise<PromptAcceptedResponse> {
  return requestJson("/api/prompts", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ prompt }),
    signal,
  });
}
```

- [ ] **Step 4: Add API success and failure regression tests**

Create `client/src/api/control-api.test.ts` with three explicit cases:

```ts
import { describe, expect, it, vi } from "vitest";
import { getConfig, submitPrompt } from "./control-api";

describe("control-api", () => {
  it("returns typed JSON from a successful request", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(JSON.stringify({
      publicSiteUrl: "https://live.example.test",
      maxPromptLength: 8_000,
      rateLimitMax: 3,
      rateLimitWindowMs: 60_000,
    }), { status: 200 })));
    await expect(getConfig()).resolves.toMatchObject({ maxPromptLength: 8_000 });
  });

  it("uses a server error message", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(
      JSON.stringify({ error: "Try again in 10 seconds." }),
      { status: 429 },
    )));
    await expect(submitPrompt("change it")).rejects.toThrow("Try again in 10 seconds.");
  });

  it("normalizes a non-JSON error", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("bad gateway", {
      status: 502,
    })));
    await expect(getConfig()).rejects.toThrow("Request failed with status 502.");
  });
});
```

Run:

```powershell
npm run typecheck
npm test
npm run build
npm run smoke:history
```

Expected: all commands exit 0 and history/control payloads remain compatible with the existing smoke fixtures.

- [ ] **Step 5: Commit the contracts and API boundary**

```powershell
git add src/shared src/types.ts src/http/control-server.ts client/src/api
git commit -m "refactor: share typed control API contracts"
```

---

### Task 3: Render the live frame and queue state from SSE

**Files:**
- Create: `client/src/hooks/useQueueEvents.ts`
- Create: `client/src/components/QueueStatus.tsx`
- Create: `client/src/components/AppHeader.tsx`
- Create: `client/src/components/GeneratedSiteFrame.tsx`
- Create: `client/src/hooks/useQueueEvents.test.tsx`
- Create: `client/src/components/QueueStatus.test.tsx`
- Modify: `client/src/App.tsx`
- Modify: `client/src/main.tsx`
- Create: `client/src/styles/global.css`

**Interfaces:**
- Produces: `ConnectionState = "connecting" | "connected" | "reconnecting"`.
- Produces: `useQueueEvents(onStateChanged): ConnectionState`.
- Consumes: `getConfig()`, `getState()`, `PublicJob[]`, and the existing `state_changed` SSE event.

- [ ] **Step 1: Add the isolated iframe and queue presentation components**

Create `GeneratedSiteFrame.tsx` with the existing security attributes:

```tsx
export function GeneratedSiteFrame({ src }: { src?: string }) {
  return (
    <iframe
      id="site-frame"
      title="The shared generated website"
      src={src}
      sandbox="allow-scripts allow-same-origin allow-forms allow-modals allow-popups allow-popups-to-escape-sandbox allow-downloads allow-pointer-lock allow-presentation allow-top-navigation-by-user-activation"
      allow="camera; microphone; geolocation; clipboard-read; clipboard-write; fullscreen"
    />
  );
}
```

Create `QueueStatus.tsx` with this pure presentation contract and shortening helper:

```ts
import type { PublicJob } from "../../../src/shared/contracts";
import type { ConnectionState } from "../hooks/useQueueEvents";

export interface QueuePresentation {
  dot: "offline" | "building" | "ready";
  label: string;
  activity: string;
}

function shortPrompt(prompt: string, maximum = 74): string {
  return prompt.length > maximum ? `${prompt.slice(0, maximum - 1)}…` : prompt;
}

export function queuePresentation(
  jobs: PublicJob[],
  connection: ConnectionState,
): QueuePresentation {
  if (connection === "reconnecting") {
    return { dot: "offline", label: "Reconnecting", activity: "Waiting for the shared queue." };
  }
  if (connection === "connecting") {
    return { dot: "offline", label: "Connecting", activity: "Loading the shared queue." };
  }
  const running = jobs.find((job) => job.status === "running");
  const queued = jobs.filter((job) => job.status === "queued");
  if (running) {
    return {
      dot: "building",
      label: queued.length ? `Building · ${queued.length} queued` : "Building",
      activity: `Now building: ${shortPrompt(running.prompt)}`,
    };
  }
  if (queued.length) {
    return {
      dot: "building",
      label: `${queued.length} queued`,
      activity: "The next change is about to begin.",
    };
  }
  return { dot: "ready", label: "Ready", activity: "Say what should happen next." };
}

export function QueueStatus(props: {
  jobs: PublicJob[];
  connection: ConnectionState;
}) {
  const presentation = queuePresentation(props.jobs, props.connection);
  return (
    <>
      <span
        className="status-dot"
        id="status-dot"
        data-state={presentation.dot}
        aria-hidden="true"
      />
      <span id="queue-label">{presentation.label}</span>
    </>
  );
}
```

`App` calls the exported `queuePresentation` to pass its activity string to the composer in Task 4.

Create `AppHeader.tsx` using the existing `.topbar`, `.brand`, `.brand-dot`, `.queue-pill`, `.status-dot`, `.pill-divider` classes. Accept `historyOpen`, `historyEnabled`, `onHistoryToggle`, `toggleRef`, `jobs`, and `connection` props; bind `disabled={!historyEnabled}` and preserve the `aria-expanded` state.

- [ ] **Step 2: Implement the EventSource lifecycle**

Create `client/src/hooks/useQueueEvents.ts`:

```ts
import { useEffect, useRef, useState } from "react";

export type ConnectionState = "connecting" | "connected" | "reconnecting";

export function useQueueEvents(onStateChanged: () => void): ConnectionState {
  const callback = useRef(onStateChanged);
  const [connection, setConnection] = useState<ConnectionState>("connecting");
  callback.current = onStateChanged;

  useEffect(() => {
    const source = new EventSource("/api/events");
    const refresh = () => callback.current();
    source.addEventListener("state_changed", refresh);
    source.onopen = () => {
      setConnection("connected");
      refresh();
    };
    source.onerror = () => setConnection("reconnecting");
    return () => {
      source.removeEventListener("state_changed", refresh);
      source.close();
    };
  }, []);

  return connection;
}
```

- [ ] **Step 3: Load configuration/state and deduplicate refreshes in `App`**

Replace the temporary `App` with a complete live-state shell that:

```ts
const [config, setConfig] = useState<ControlConfigResponse>();
const [state, setState] = useState<ControlStateResponse>();
const [configError, setConfigError] = useState<string>();
const [stateError, setStateError] = useState<string>();
const stateRequest = useRef<Promise<void> | undefined>(undefined);
const stateController = useRef<AbortController | undefined>(undefined);

const refreshState = useCallback(() => {
  if (stateRequest.current && !stateController.current?.signal.aborted) {
    return stateRequest.current;
  }
  const controller = new AbortController();
  stateController.current = controller;
  const request = getState(controller.signal)
    .then((next) => {
      if (controller.signal.aborted) return;
      setState(next);
      setStateError(undefined);
    })
    .catch((error: unknown) => {
      if (!controller.signal.aborted) {
        setStateError(errorMessage(error, "Could not load the shared queue."));
      }
    })
    .finally(() => {
      if (stateRequest.current === request) stateRequest.current = undefined;
    });
  stateRequest.current = request;
  return request;
}, []);
```

On each mount-effect setup, create a fresh configuration controller, call `getConfig(controller.signal)`, and then call `refreshState()`. Ignore configuration errors after that controller is aborted. On cleanup, abort both the configuration controller and `stateController.current`. This fresh-controller rule is required for React Strict Mode's setup-cleanup-setup behavior. Pass `refreshState` to `useQueueEvents`. Construct the live frame URL only when both values exist:

```ts
const liveUrl = config && state
  ? withRelease(config.publicSiteUrl, state.currentReleaseId)
  : undefined;
```

`withRelease(base, releaseId)` must use `new URL(base)`, set the `release` search parameter, and return `url.toString()`. Render `GeneratedSiteFrame`, `AppHeader`, the existing `.control-layer`, and explicit configuration/state error status text. Keep the history toggle disabled until Task 5.

- [ ] **Step 4: Migrate existing styling without redesign**

Copy all 314 lines of `public/styles.css` byte-for-byte to `client/src/styles/global.css`; do not remove the source file. Import it in `client/src/main.tsx`:

```ts
import "./styles/global.css";
```

Because the React components retain the current IDs and class names, no selector rewrite is expected in this task.

- [ ] **Step 5: Test queue states and EventSource cleanup**

Add table-driven assertions in `QueueStatus.test.tsx` for Connecting, Reconnecting, Ready, queued count, and Building copy. In `useQueueEvents.test.tsx`, install a fake `EventSource` with `addEventListener`, `removeEventListener`, `close`, `onopen`, and `onerror`; render a harness and assert:

```ts
expect(screen.getByTestId("connection")).toHaveTextContent("connecting");
fakeSource.onopen?.(new Event("open"));
expect(onStateChanged).toHaveBeenCalledTimes(1);
fakeSource.emit("state_changed");
expect(onStateChanged).toHaveBeenCalledTimes(2);
fakeSource.onerror?.(new Event("error"));
expect(screen.getByTestId("connection")).toHaveTextContent("reconnecting");
unmount();
expect(fakeSource.close).toHaveBeenCalledOnce();
```

Run:

```powershell
npm run typecheck
npm test
npm run build:client
```

Expected: all commands exit 0 and the Vite build contains the migrated interface stylesheet.

- [ ] **Step 6: Commit the live queue shell**

```powershell
git add client/src
git commit -m "feat: render live queue state in React"
```

---

### Task 4: Implement the prompt composer

**Files:**
- Create: `client/src/components/PromptComposer.tsx`
- Create: `client/src/components/PromptComposer.test.tsx`
- Modify: `client/src/App.tsx`

**Interfaces:**
- Consumes: `maxPromptLength`, queue activity copy, and `submitPrompt()`.
- Produces: `onAccepted(): void` callback after a 202 response.
- Produces: a forwarded `HTMLTextAreaElement` ref for preview focus restoration.

- [ ] **Step 1: Implement draft-safe submission and autosizing**

Create `PromptComposer.tsx` as `forwardRef<HTMLTextAreaElement, PromptComposerProps>`. Use these props:

```ts
interface PromptComposerProps {
  maxPromptLength: number;
  activity: string;
  previewing: boolean;
  onAccepted: () => void;
}
```

The submit handler must follow this exact transition:

```ts
const prompt = draft.trim();
if (!prompt || submitting || previewing) return;
const controller = new AbortController();
submissionController.current = controller;
setSubmitting(true);
setMessage("Adding your change to the shared queue…");
try {
  const result = await submitPrompt(prompt, controller.signal);
  setDraft("");
  setMessage(result.queuePosition > 1
    ? `Queued in position ${result.queuePosition}. It will publish automatically.`
    : "Your build is next and will publish automatically.");
  onAccepted();
  inputRef.current?.focus();
} catch (error) {
  if (!controller.signal.aborted) setMessage(errorMessage(error));
} finally {
  if (submissionController.current === controller) {
    submissionController.current = undefined;
  }
  if (!controller.signal.aborted) setSubmitting(false);
}
```

Declare `submissionController` as `useRef<AbortController | undefined>(undefined)` and abort it in an unmount effect. Use an internal textarea ref and `useImperativeHandle(forwardedRef, () => inputRef.current as HTMLTextAreaElement)` so `App` receives the live input element. Keep the draft on failure. The displayed message is `Return to live before prompting a new change.` whenever `previewing` is true. Detect a true-to-false preview transition and restore `Every build goes live automatically.`. Autosize the textarea after every draft change with `height = auto` followed by `Math.min(scrollHeight, 160)px`. Ctrl+Enter and Command+Enter call `form.requestSubmit()`.

Render the existing `.composer`, `.composer-context`, `.composer-row`, `.composer-meta`, `.submit-button`, `.shortcut`, and `sr-only` markup and copy exactly, including `Build it`, `↗`, and `⌘`/`↵`.

- [ ] **Step 2: Integrate prompt acceptance without optimistic job state**

In `App`, create `promptInputRef`, derive activity from the queue presentation helper, and render:

```tsx
<div className="bottom-controls">
  {config ? (
    <PromptComposer
      ref={promptInputRef}
      maxPromptLength={config.maxPromptLength}
      activity={queueActivity}
      previewing={false}
      onAccepted={() => { void refreshState(); }}
    />
  ) : null}
</div>
```

Do not insert a queued job into React state. The accepted-position message is immediate feedback; `/api/state` remains authoritative.

- [ ] **Step 3: Add prompt behavior tests**

Mock `submitPrompt` and cover all of these assertions in `PromptComposer.test.tsx`:

```ts
await user.type(input, "  draw a horse  ");
await user.click(screen.getByRole("button", { name: "Build it" }));
expect(submitPrompt).toHaveBeenCalledWith("draw a horse");
expect(input).toHaveValue("");
expect(onAccepted).toHaveBeenCalledOnce();
expect(screen.getByRole("status")).toHaveTextContent("Your build is next");
```

Add separate cases for queue position 3, rejected submission preserving the draft, Ctrl+Enter, Command+Enter, duplicate-submit blocking, prompt-disabled archive preview, and returning live restoring default copy.

Run:

```powershell
npm run typecheck
npm test
npm run build:client
```

Expected: all commands exit 0; the draft-preservation and keyboard cases pass.

- [ ] **Step 4: Commit the composer**

```powershell
git add client/src/App.tsx client/src/components/PromptComposer.tsx client/src/components/PromptComposer.test.tsx
git commit -m "feat: add typed React prompt composer"
```

---

### Task 5: Implement Generation Archive loading and panel semantics

**Files:**
- Create: `client/src/hooks/useGenerationHistory.ts`
- Create: `client/src/components/GenerationPanel.tsx`
- Create: `client/src/components/GenerationRow.tsx`
- Create: `client/src/hooks/useGenerationHistory.test.tsx`
- Create: `client/src/components/GenerationPanel.test.tsx`
- Modify: `client/src/App.tsx`

**Interfaces:**
- Produces: `useGenerationHistory(enabled)` returning `{ data, error, loading, refresh }`.
- Produces: `GenerationPanel` selection through `onSelect(item)` without owning iframe navigation.
- Consumes: `ReleaseHistoryResponse`, `ReleaseHistoryItem`, and `getHistory()`.

- [ ] **Step 1: Implement retained-data, deduplicated history loading**

Create `useGenerationHistory.ts`. Keep the last successful `data` when a later refresh fails and use this implementation shape:

```ts
import { useCallback, useEffect, useRef, useState } from "react";
import type { ReleaseHistoryResponse } from "../../../src/shared/contracts";
import { errorMessage, getHistory } from "../api/control-api";

export interface GenerationHistoryState {
  data?: ReleaseHistoryResponse;
  error?: string;
  loading: boolean;
  refresh: () => Promise<void>;
}

export function useGenerationHistory(enabled: boolean): GenerationHistoryState {
  const [data, setData] = useState<ReleaseHistoryResponse>();
  const [error, setError] = useState<string>();
  const [loading, setLoading] = useState(false);
  const inFlight = useRef<Promise<void> | undefined>(undefined);
  const controller = useRef<AbortController | undefined>(undefined);
  const mounted = useRef(false);

  const refresh = useCallback((): Promise<void> => {
    if (inFlight.current && !controller.current?.signal.aborted) {
      return inFlight.current;
    }
    const nextController = new AbortController();
    controller.current = nextController;
    setLoading(true);
    const request = getHistory(nextController.signal)
      .then((next) => {
        if (nextController.signal.aborted || !mounted.current) return;
        setData(next);
        setError(undefined);
      })
      .catch((cause: unknown) => {
        if (!nextController.signal.aborted && mounted.current) {
          setError(errorMessage(cause, "History is temporarily unavailable."));
        }
      })
      .finally(() => {
        if (inFlight.current === request) inFlight.current = undefined;
        if (controller.current === nextController && mounted.current) setLoading(false);
      });
    inFlight.current = request;
    return request;
  }, []);

  useEffect(() => {
    mounted.current = true;
    if (enabled) void refresh();
    return () => {
      mounted.current = false;
      controller.current?.abort();
    };
  }, [enabled, refresh]);

  return { data, error, loading, refresh };
}
```

The aborted-request guard permits React Strict Mode's effect setup-cleanup-setup cycle to start a fresh request. A successful request sets new data and clears the error. A failed non-abort request sets `History is temporarily unavailable.` or the thrown message without clearing data. Multiple calls while a live request is in flight return the same promise.

- [ ] **Step 2: Render semantic history rows**

Create `GenerationRow.tsx`:

```tsx
import type { ReleaseHistoryItem } from "../../../src/shared/contracts";

interface Props {
  item: ReleaseHistoryItem;
  selected: boolean;
  onSelect: (item: ReleaseHistoryItem) => void;
  onFocus: () => void;
}

function formatTime(value: string): string {
  return new Intl.DateTimeFormat(undefined, {
    hour: "numeric",
    minute: "2-digit",
  }).format(new Date(value));
}

export function GenerationRow({ item, selected, onSelect, onFocus }: Props) {
  const status = !item.available
    ? "Expired"
    : item.current
      ? "Live"
      : item.status === "published_error"
        ? "Published error"
        : "Published";
  const marker = !item.available ? "expired" : item.current ? "live" : item.status;
  const className = [
    "history-item",
    !item.available && "is-expired",
    item.current && "is-current",
    selected && "is-selected",
  ].filter(Boolean).join(" ");
  const content = (
    <>
      <span className="history-marker" data-status={marker} aria-hidden="true" />
      <div>
        <p className="history-prompt">{item.prompt}</p>
        <div className="history-meta">
          <span>{status}</span>
          <time className="history-time" dateTime={item.publishedAt}>
            {formatTime(item.publishedAt)}
          </time>
          {item.available ? <span className="history-action">View</span> : null}
        </div>
      </div>
    </>
  );

  if (!item.available) {
    return (
      <article className={className} data-release-id={item.releaseId}>
        {content}
      </article>
    );
  }
  return (
    <button
      type="button"
      className={className}
      data-release-id={item.releaseId}
      aria-pressed={selected}
      onClick={() => onSelect(item)}
      onFocus={onFocus}
    >
      {content}
    </button>
  );
}
```

This preserves status precedence, interactive semantics, localized time, and the existing `View` action.

- [ ] **Step 3: Implement panel open/close and focus recovery**

Create `GenerationPanel.tsx` with this interface and focus implementation:

```tsx
import { useEffect, useLayoutEffect, useRef, type RefObject } from "react";
import type { ReleaseHistoryItem } from "../../../src/shared/contracts";
import { GenerationRow } from "./GenerationRow";

interface Props {
  open: boolean;
  items: ReleaseHistoryItem[];
  error?: string;
  loading: boolean;
  selectedReleaseId?: string;
  closeButtonRef: RefObject<HTMLButtonElement | null>;
  onClose: (reason: "button" | "escape") => void;
  onSelect: (item: ReleaseHistoryItem) => void;
}

export function GenerationPanel(props: Props) {
  const list = useRef<HTMLDivElement>(null);
  const wasOpen = useRef(false);
  const focusedRow = useRef<{ releaseId: string; index: number } | undefined>(undefined);

  useEffect(() => {
    if (props.open && !wasOpen.current) props.closeButtonRef.current?.focus();
    wasOpen.current = props.open;
  }, [props.closeButtonRef, props.open]);

  useEffect(() => {
    if (!props.open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") props.onClose("escape");
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [props.onClose, props.open]);

  useLayoutEffect(() => {
    const previous = focusedRow.current;
    const container = list.current;
    if (!props.open || !previous || !container) return;
    if (document.activeElement === props.closeButtonRef.current) return;
    const children = Array.from(container.children);
    const buttons = Array.from(
      container.querySelectorAll<HTMLButtonElement>("button[data-release-id]"),
    );
    const same = buttons.find(
      (button) => button.dataset.releaseId === previous.releaseId,
    );
    if (same) {
      same.focus();
      return;
    }
    const indexed = buttons.map((button) => ({
      button,
      index: children.indexOf(button),
    }));
    const target = indexed.find((candidate) => candidate.index >= previous.index)
      ?? [...indexed].reverse().find((candidate) => candidate.index < previous.index);
    (target?.button ?? props.closeButtonRef.current)?.focus();
  }, [props.closeButtonRef, props.items, props.open]);

  const emptyMessage = props.loading
    ? "Loading generations…"
    : props.error ?? "Published generations will appear here.";

  return (
    <aside
      className={`history-panel${props.open ? " is-open" : ""}`}
      aria-hidden={!props.open}
      aria-label="Saved generations"
    >
      <div className="history-header">
        <div>
          <p className="panel-kicker">The shared timeline</p>
          <h2>Generations</h2>
        </div>
        <button
          ref={props.closeButtonRef}
          className="close-button"
          type="button"
          aria-label="Close history"
          onClick={() => props.onClose("button")}
        >
          ×
        </button>
      </div>
      <div className="history-list" ref={list}>
        {props.items.map((item, index) => (
          <GenerationRow
            key={item.releaseId}
            item={item}
            selected={props.selectedReleaseId === item.releaseId}
            onSelect={props.onSelect}
            onFocus={() => {
              focusedRow.current = { releaseId: item.releaseId, index };
            }}
          />
        ))}
      </div>
      {props.items.length === 0 ? (
        <p className="history-empty">{emptyMessage}</p>
      ) : props.error ? (
        <p className="history-empty">{props.error}</p>
      ) : null}
    </aside>
  );
}
```

The layout effect keeps a stable row focused by release ID, then moves to the next available DOM index, previous available index, or close button when that row expires.

- [ ] **Step 4: Integrate history refreshes and independent errors**

In `App`:

```ts
const history = useGenerationHistory(Boolean(config));
const refreshAll = useCallback(() => {
  void refreshState();
  void history.refresh();
}, [history.refresh, refreshState]);
const connection = useQueueEvents(refreshAll);
```

Open the panel from `AppHeader`, enable its toggle once configuration has loaded, and render `GenerationPanel`. Closing via Escape must set `historyOpen` false and focus the toggle; closing via its close button only sets false because focus is already controlled by the click target. A history error must render in the panel without replacing queue state, the iframe, or the live composer.

- [ ] **Step 5: Add history loading, row, and focus tests**

In `useGenerationHistory.test.tsx`, assert initial load, in-flight deduplication, retained successful data after a later failure, automatic load only when enabled, and abort cleanup.

In `GenerationPanel.test.tsx`, cover:

```ts
expect(screen.getByText("Expired")).toBeInTheDocument();
expect(screen.getByText("Live")).toBeInTheDocument();
expect(screen.getByRole("button", { name: /Old generation/ })).toHaveAttribute("aria-pressed", "false");
```

Also assert panel-open focus, Escape callback mode, selecting an available row, inability to select an expired row, and focus moving to the next available row when the focused row expires.

Run:

```powershell
npm run typecheck
npm test
npm run build:client
```

Expected: all commands exit 0; history errors do not remove the composer in `App` tests.

- [ ] **Step 6: Commit Generation Archive rendering**

```powershell
git add client/src/App.tsx client/src/hooks/useGenerationHistory* client/src/components/GenerationPanel* client/src/components/GenerationRow*
git commit -m "feat: add React generation archive panel"
```

---

### Task 6: Add archive preview selection and recovery boundaries

**Files:**
- Create: `client/src/hooks/usePreviewSelection.ts`
- Create: `client/src/components/PreviewBanner.tsx`
- Create: `client/src/components/ControlPlaneErrorBoundary.tsx`
- Create: `client/src/hooks/usePreviewSelection.test.tsx`
- Create: `client/src/components/ControlPlaneErrorBoundary.test.tsx`
- Modify: `client/src/App.tsx`
- Modify: `client/src/main.tsx`
- Modify: `client/src/styles/global.css`
- Modify: `client/src/App.test.tsx`

**Interfaces:**
- Produces: `{ selected, select, clear }` from `usePreviewSelection(items)`.
- Produces: `PreviewBanner(item, onBackToLive)` that focuses its action on mount.
- Consumes: latest `currentReleaseId`, `publicSiteUrl`, and `historySiteUrl`.

- [ ] **Step 1: Implement stable preview selection**

Create `usePreviewSelection.ts`:

```ts
import { useEffect, useState } from "react";
import type { ReleaseHistoryItem } from "../../../src/shared/contracts";

export function usePreviewSelection(items: ReleaseHistoryItem[]) {
  const [selected, setSelected] = useState<ReleaseHistoryItem>();

  useEffect(() => {
    if (!selected) return;
    const refreshed = items.find((item) => item.releaseId === selected.releaseId);
    if (refreshed) setSelected(refreshed);
  }, [items, selected?.releaseId]);

  return {
    selected,
    select: (item: ReleaseHistoryItem) => {
      if (item.available) setSelected(item);
    },
    clear: () => setSelected(undefined),
  };
}
```

The effect updates selected metadata, including an expired flag, without silently selecting another release. If a failed history refresh retains old data, selection remains unchanged.

- [ ] **Step 2: Add preview banner and top-level recovery**

Create `PreviewBanner.tsx`:

```tsx
import { useEffect, useRef } from "react";
import type { ReleaseHistoryItem } from "../../../src/shared/contracts";

function description(item: ReleaseHistoryItem): string {
  const time = new Intl.DateTimeFormat(undefined, {
    hour: "numeric",
    minute: "2-digit",
  }).format(new Date(item.publishedAt));
  const prompt = item.prompt.length > 90
    ? `${item.prompt.slice(0, 89)}…`
    : item.prompt;
  return `${time} · ${prompt}`;
}

export function PreviewBanner(props: {
  item: ReleaseHistoryItem;
  onBackToLive: () => void;
}) {
  const button = useRef<HTMLButtonElement>(null);
  useEffect(() => button.current?.focus(), []);
  return (
    <section className="preview-banner" aria-live="polite">
      <div>
        <strong>Viewing an older generation</strong>
        <span>{description(props.item)}</span>
      </div>
      <button ref={button} type="button" onClick={props.onBackToLive}>
        Back to live
      </button>
    </section>
  );
}
```

Create `ControlPlaneErrorBoundary.tsx` as this class error boundary so tests can inject a reload spy without redefining `window.location`:

```tsx
import { Component, type ReactNode } from "react";

interface Props {
  children: ReactNode;
  onReload?: () => void;
}

interface State {
  failed: boolean;
}

export class ControlPlaneErrorBoundary extends Component<Props, State> {
  state: State = { failed: false };

  static getDerivedStateFromError(): State {
    return { failed: true };
  }

  render() {
    if (!this.state.failed) return this.props.children;
    const onReload = this.props.onReload ?? (() => window.location.reload());
    return (
      <main className="control-error" role="alert">
        <h1>The control interface needs to reload.</h1>
        <p>The generated website and queue are still separate from this screen.</p>
        <button type="button" onClick={onReload}>Reload</button>
      </main>
    );
  }
}
```

Wrap `<App />` with this boundary in `main.tsx`.

- [ ] **Step 3: Coordinate pinned archive and newest-live URLs in `App`**

Derive the selected item from `usePreviewSelection(history.data?.items ?? [])`. Compute the iframe URL as:

```ts
const frameUrl = selected && history.data
  ? withRelease(history.data.historySiteUrl, selected.releaseId)
  : config && state
    ? withRelease(config.publicSiteUrl, state.currentReleaseId)
    : undefined;
```

On selection: close the panel, call `select(item)`, and let `PreviewBanner` focus `Back to live`. While selected, pass `previewing={true}` to `PromptComposer`. Do not change `frameUrl` when SSE provides a newer `currentReleaseId`.

On return live:

```ts
clear();
requestAnimationFrame(() => promptInputRef.current?.focus());
```

Because `frameUrl` is derived from the latest state after `clear()`, it must use the newest live release. Keep the banner and return-live action available when history refresh fails.

- [ ] **Step 4: Add recovery styling without redesigning existing controls**

Append to `global.css`:

```css
.control-error {
  min-height: 100vh;
  display: grid;
  place-content: center;
  gap: 0.75rem;
  padding: 2rem;
  color: #f2f5f3;
  background: #121514;
  text-align: center;
}

.control-error button {
  justify-self: center;
  padding: 0.75rem 1rem;
  border: 1px solid rgba(255, 255, 255, 0.24);
  border-radius: 999px;
  color: inherit;
  background: rgba(255, 255, 255, 0.08);
  cursor: pointer;
}
```

- [ ] **Step 5: Replace the shell test with the complete critical component journey**

Mock `control-api` and `EventSource` in `App.test.tsx`. Seed one current, one old available, and one expired history item. Test this exact sequence:

```ts
render(<App />);
await screen.findByText("Ready");
await user.click(screen.getByRole("button", { name: /History/ }));
await user.click(screen.getByRole("button", { name: /Old generation/ }));
expect(screen.getByTitle("The shared generated website"))
  .toHaveAttribute("src", expect.stringContaining("release=release-old"));
expect(screen.getByLabelText("Describe the next change")).toBeDisabled();

currentState.currentReleaseId = "release-live-2";
fakeEventSource.emit("state_changed");
expect(screen.getByTitle("The shared generated website"))
  .toHaveAttribute("src", expect.stringContaining("release=release-old"));

await user.click(screen.getByRole("button", { name: "Back to live" }));
expect(screen.getByTitle("The shared generated website"))
  .toHaveAttribute("src", expect.stringContaining("release=release-live-2"));
expect(screen.getByLabelText("Describe the next change")).toHaveFocus();
```

Add cases for history failure during preview, state failure leaving history usable, configuration failure shell copy, and SSE reconnect reconciliation. In `usePreviewSelection.test.tsx`, select an available item, rerender with that same release marked unavailable, assert the selected metadata updates without clearing or switching IDs, then call `clear()` and assert selection is absent. Test the error boundary by passing `onReload={reloadSpy}`, rendering a throwing child, clicking Reload, and asserting `reloadSpy` was called once.

Run:

```powershell
npm run typecheck
npm test
npm run build:client
```

Expected: all commands exit 0 and the component journey proves preview pinning and newest-live return.

- [ ] **Step 6: Commit preview and resilience behavior**

```powershell
git add client/src
git commit -m "feat: preserve archive preview and recovery behavior"
```

---

### Task 7: Cut production static delivery over to Vite

**Files:**
- Modify: `src/http/control-server.ts`
- Modify: `scripts/smoke.mjs`
- Modify: `package.json`
- Delete: `scripts/history-ui-smoke.mjs`
- Delete: `public/index.html`
- Delete: `public/app.js`
- Delete: `public/styles.css`

**Interfaces:**
- Produces: Express static delivery from `dist/client` with `maxAge: 0` and ETags.
- Produces: Playwright coverage of the production-built critical journey.
- Removes: the old VM-based vanilla UI smoke after equivalent React coverage exists.

- [ ] **Step 1: Switch Express to built client assets**

In `src/http/control-server.ts`, replace the old static root only after all Task 6 checks pass:

```ts
app.use(express.static(path.join(config.projectRoot, "dist", "client"), {
  etag: true,
  maxAge: 0,
}));
```

No SPA fallback is needed because the design has no client router. Keep the API and error middleware ordering unchanged.

- [ ] **Step 2: Verify production client delivery and secret absence in the main smoke**

After the control health check in `scripts/smoke.mjs`, add:

```js
const controlHtmlResponse = await fetch(`${controlUrl}/`);
assert.equal(controlHtmlResponse.status, 200);
const controlHtml = await controlHtmlResponse.text();
assert.match(controlHtml, /<div id="root"><\/div>/);
const assetPaths = [...controlHtml.matchAll(/(?:src|href)="([^"]+\/assets\/[^"]+)"/g)]
  .map((match) => match[1]);
assert.ok(assetPaths.length > 0, "The Vite shell should reference built assets.");
for (const assetPath of assetPaths) {
  const asset = await fetch(new URL(assetPath, controlUrl));
  assert.equal(asset.status, 200);
  assert.doesNotMatch(await asset.text(), /OPENROUTER_API_KEY|must-not-reach-generated-builds/);
}
```

- [ ] **Step 3: Add the critical Playwright journey against production output**

In `scripts/smoke.mjs`, add `import { chromium } from "@playwright/test";` and declare `let browser;` beside the existing server lifecycle variables. Immediately before the UI journey set `browser = await chromium.launch({ headless: true });`. In the existing `finally`, run `if (browser) await browser.close();` before `stopServer()`. Use the already-running production server and existing mock agent. Add one UI-submitted prompt, discover its job ID through `/api/state`, wait for publication, and then run:

```js
const page = await browser.newPage();
await page.goto(controlUrl);
await page.getByLabel("Describe the next change").fill("paint a browser smoke garden");
await page.getByRole("button", { name: "Build it" }).click();
const uiJob = await waitFor("the browser-submitted job", async () => {
  const nextState = await json(`${controlUrl}/api/state`);
  return nextState.jobs.find((job) => job.prompt === "paint a browser smoke garden");
});
await waitForJob(uiJob.id);
await page.getByRole("button", { name: /History/ }).click();
await page.locator(".history-item:not(.is-current):not(.is-expired)").first().click();
await page.getByRole("button", { name: "Back to live" }).waitFor();
assert.equal(await page.getByLabel("Describe the next change").isDisabled(), true);
await page.getByRole("button", { name: "Back to live" }).click();
assert.equal(await page.getByLabel("Describe the next change").isEnabled(), true);
await page.close();
```

Add `browser:install` to package scripts:

```json
"browser:install": "playwright install chromium"
```

- [ ] **Step 4: Remove superseded vanilla client and VM smoke**

Delete `public/index.html`, `public/app.js`, `public/styles.css`, and `scripts/history-ui-smoke.mjs`. Change the history smoke script to:

```json
"smoke:history": "node scripts/history-smoke.mjs"
```

The React component tests now own detailed DOM/focus regression coverage; the main Playwright smoke owns the production-built end-to-end journey.

- [ ] **Step 5: Run the complete local cutover verification**

Run:

```powershell
npm run browser:install
npm run typecheck
npm test
npm run build
npm run smoke:history
npm run smoke
```

Expected: every command exits 0; Express serves the Vite shell; a UI-submitted prompt publishes; archive preview remains pinned; Back to live restores the newest release; built assets contain no OpenRouter secret names or values.

- [ ] **Step 6: Commit the atomic static-root cutover**

```powershell
git add src/http/control-server.ts scripts package.json public
git commit -m "feat: serve the React control interface"
```

---

### Task 8: Update Docker packaging and operator documentation

**Files:**
- Modify: `deploy/Dockerfile`
- Modify: `README.md`

**Interfaces:**
- Produces: a production image containing `dist/server`, `dist/client`, seed source, and no obsolete `public/` copy.
- Preserves: Compose services, ports, runtime bind mount, read-only filesystem, Docker build isolation, health check, Caddy routing, and environment variables.

- [ ] **Step 1: Build and copy both production artifacts in Docker**

Replace the build-stage copy/build section in `deploy/Dockerfile` with:

```dockerfile
COPY package.json package-lock.json ./
RUN npm ci
COPY tsconfig.json ./
COPY client ./client
COPY src ./src
RUN npm run build
```

Keep `COPY --from=build /app/dist ./dist`, remove `COPY public ./public`, retain both seed directories, and change the command to:

```dockerfile
CMD ["node", "dist/server/index.js"]
```

Do not alter the runtime user, Docker CLI copy, read-only assumptions, ports, or runtime directory ownership.

- [ ] **Step 2: Document the new development and verification workflow**

Update README sections precisely:

- `npm run dev` starts Express on port 3000 and Vite on port 5173.
- Local development opens `http://localhost:5173`; Vite proxies `/api` to Express.
- `npm run build` emits `dist/server` and `dist/client`.
- `npm run browser:install` installs Chromium once for the production UI smoke.
- Verification order is `typecheck`, `test`, `build`, `smoke:history`, then `smoke`.
- The React control interface is immutable server-built code; generated sites remain arbitrary isolated iframe content.
- Production still exposes build, live, and history domains exactly as before.

Do not change OpenRouter, VPS, Porkbun, retention, archive cookie, or security documentation except where an old `dist/index.js` or `public/` path is named.

- [ ] **Step 3: Verify the image and all local gates**

Run:

```powershell
npm run typecheck
npm test
npm run build
npm run smoke:history
npm run smoke
docker build -f deploy/Dockerfile -t build-a-website-together:react-control .
docker run --rm build-a-website-together:react-control node -e "const fs=require('node:fs'); for (const p of ['dist/server/index.js','dist/client/index.html']) if (!fs.existsSync(p)) process.exit(1)"
```

Expected: all commands exit 0; the image contains both artifact roots and starts from `dist/server/index.js`.

- [ ] **Step 4: Perform manual acceptance before deployment**

Start the production build locally in PowerShell, then verify at desktop and mobile widths:

```powershell
npm run build
$env:MOCK_AGENT = "true"
npm start
```

1. The styling materially matches the current control interface.
2. Idle, queued, building, reconnecting, published, and published-error states are legible.
3. A prompt clears only after acceptance and every accepted build publishes automatically.
4. Generation Archive opens, closes with its button and Escape, and preserves focus.
5. Available, live, selected, and expired entries have correct semantics.
6. An archived generation remains pinned while a new live generation publishes.
7. Back to live selects the newest release and focuses the prompt.
8. A broken generated site does not remove or crash the control interface.
9. A history failure does not disable prompting in live mode.

Expected: all nine checks pass before pushing or deploying.

- [ ] **Step 5: Commit production packaging and documentation**

```powershell
git add deploy/Dockerfile README.md
git commit -m "docs: package and operate the React control interface"
```

---

## Final Review Checklist

- [ ] `git diff origin/main...HEAD --check` reports no whitespace errors.
- [ ] `npm run typecheck` passes for strict server and client TypeScript.
- [ ] `npm test` passes all API, hook, component, focus, preview, and recovery tests.
- [ ] `npm run build` emits both production artifact roots.
- [ ] `npm run smoke:history` preserves archive API, retention, cookie, and file-serving behavior.
- [ ] `npm run smoke` passes FIFO, automatic publication, generated-build isolation, production-client delivery, secret scan, and Playwright UI journey.
- [ ] The production Docker image contains both artifacts and retains current runtime hardening.
- [ ] Manual desktop/mobile acceptance passes before deployment.
- [ ] No generated-site source, API key, or server-only module is bundled into `dist/client`.
- [x] The rollback target is the pre-refactor base commit `582b8f3`, not Task 7's parent; an isolated Docker build, container start, control health check, and generated-site health check passed from that commit on 2026-07-22.
