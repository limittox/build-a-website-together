# Build a Website Together

A single public frontend that anyone can rewrite with a prompt. Prompts enter a shared FIFO queue, an OpenRouter-powered coding agent edits the current frontend source, and every result publishes automatically. Successful builds replace the site; failed builds publish their error output so the next visitor can repair them.

The generated page can break itself. The prompt composer cannot: the immutable React control interface is built with the server and loads each arbitrary generated site in an isolated, cross-origin iframe.

## What the MVP includes

- One globally shared frontend project
- Anonymous prompts with lightweight per-IP throttling
- Durable, exactly-one-at-a-time FIFO processing
- OpenRouter tool-calling agent with scoped file access
- Arbitrary frontend source and npm dependency edits
- Automatic static builds and immutable releases
- Automatic build-error releases
- Live queue state and a searchable generation archive of screenshot cards over server-sent events
- A deterministic mock agent for local demos and verification

The MVP deliberately does not generate backend routes, synchronize arbitrary in-page state, or run multiple queue workers.

## Requirements

- Node.js 22.12.0 or newer
- An OpenRouter API key for live model edits

## Start locally

```powershell
Copy-Item .env.example .env
npm install
npm run dev
```

`npm run dev` starts Express on `CONTROL_PORT` (3000 by default) and Vite on port 5173. Open the control interface at [http://localhost:5173](http://localhost:5173); Vite loads the root `.env` file and proxies `/api` requests to the same `CONTROL_PORT`. A `CONTROL_PORT` already set in the process environment takes precedence over the root `.env` value. The generated site is served separately at [http://localhost:4173](http://localhost:4173) and is normally viewed through the control interface.

For a production build, `npm run build` emits the compiled server in `dist/server` and the Vite client in `dist/client`. Express serves that immutable client in production while generated sites remain arbitrary, isolated iframe content.

Put your OpenRouter key in `.env`:

```dotenv
OPENROUTER_API_KEY=your_key_here
OPENROUTER_MODEL=openai/gpt-5.2
```

The selected model must support tool calling. The key never enters browser code or the mutable frontend workspace.

## Offline demonstration mode

To exercise the complete queue and publication flow without spending model credits:

```dotenv
MOCK_AGENT=true
```

Normal prompts produce a polished page containing the request. A prompt containing `[break]` produces invalid JavaScript, causing the platform to publish its build-error page. The next normal prompt repairs it.

## Runtime behavior

The server initializes `runtime/` on first start:

```text
runtime/
├── state.json                 durable queue and release metadata
├── current-release.json       atomic live-release pointer
├── site-source/               canonical source for the next agent
├── workspaces/                temporary per-job editing directories
└── releases/                  immutable successful or error releases
    └── <release-id>/
        ├── ...                 generated static files
        └── .archive/
            ├── manifest.json   generation metadata and capture state
            └── thumbnail.jpg   retained screenshot preview
```

For each job, the worker copies canonical source into a fresh workspace, lets the agent edit it, installs dependencies, runs the frontend build, preserves the edited source, and publishes either `dist/` or an error page. A later job therefore sees broken source plus the previous build error and can repair it. The `.archive/manifest.json` and `.archive/thumbnail.jpg` files are control-plane archive artifacts, not routes served by generated sites.

Interrupted `running` jobs return to the queue when the server restarts.

## Generation archive

The Archive workspace presents searchable screenshot cards instead of prompt rows. Each published generation receives an AI-provided title and one fixed category: `game`, `tool`, `art`, `website`, or `experiment`. Use the **Working** and **Failed** filters, category filters, and title-or-prompt search to locate a release.

The archive also shows the running build and FIFO queued prompts immediately.
These temporary cards expose live status and prompt details, then become normal
screenshot cards after publication.

Opening a card shows its details without changing the iframe. Choose **View generation** explicitly to preview that retained release on the archive origin; **Back to live** returns the iframe and prompt composer to the newest live release. Older retained releases without an archive manifest use a safe legacy title/category fallback so they remain discoverable.

Production includes the project-pinned Playwright Chromium. Screenshot capture runs asynchronously with single concurrency, so publication never waits for a preview. If Chromium is unavailable, releases, the queue, and the archive remain available with placeholder cards instead of screenshots.

## Configuration

| Variable | Default | Purpose |
| --- | --- | --- |
| `OPENROUTER_API_KEY` | empty | Server-side OpenRouter bearer token |
| `OPENROUTER_MODEL` | `openai/gpt-5.2` | Tool-capable model ID |
| `MOCK_AGENT` | `false` | Use the deterministic offline agent |
| `CONTROL_PORT` | `3000` | Prompt UI and API port |
| `SITE_PORT` | `4173` | Mutable release origin port |
| `PUBLIC_SITE_URL` | `http://localhost:4173` | Browser-visible generated-site origin |
| `RUNTIME_DIR` | `runtime` | Durable mutable data directory |
| `MAX_PROMPT_LENGTH` | `8000` | Maximum prompt characters |
| `RATE_LIMIT_MAX` | `3` | Accepted prompts per IP/window |
| `RATE_LIMIT_WINDOW_MS` | `60000` | Rate-limit window |
| `AGENT_MAX_TURNS` | `24` | Maximum model tool-call turns per job |
| `BUILD_TIMEOUT_MS` | `120000` | Per-command install/build timeout |
| `BUILD_RUNNER` | `local` | Use `docker` for disposable production builds |
| `BUILD_HOST_RUNTIME_DIR` | empty | Host runtime path mounted into the app container |
| `BUILD_DOCKER_IMAGE` | `node:22-bookworm-slim` | Disposable build image |
| `BUILD_DOCKER_CPUS` | `1` | CPU limit for generated builds |
| `BUILD_DOCKER_MEMORY` | `1536m` | Memory and swap limit for generated builds |
| `BUILD_DOCKER_PIDS_LIMIT` | `256` | Process limit for generated builds |
| `BUILD_WORKSPACE_SIZE` | `1g` | Size limit for the generated-build tmpfs |
| `MAX_RELEASE_BYTES` | `100000000` | Maximum published static bundle size |
| `MAX_RELEASES` | `100` | Maximum immutable releases retained on disk |
| `MAX_RELEASE_STORAGE_BYTES` | `5000000000` | Maximum aggregate bytes retained by immutable releases |
| `HISTORY_SITE_URL` | `http://history.localhost:4173` | Browser-visible immutable-generation archive origin |
| `HISTORY_DOMAIN` | `history.localhost` | Hostname that selects immutable-generation archive serving |
| `TRUST_PROXY_HOPS` | `0` | Trusted reverse-proxy hops for per-IP throttling |

## HTTP surface

```text
GET  /health          process health and agent mode
GET  /api/config      browser-safe configuration
GET  /api/state       current release and recent jobs
GET  /api/history     published generation metadata and artifact availability
GET  /api/history/:releaseId/thumbnail  immutable JPEG thumbnail when ready
POST /api/prompts     enqueue { "prompt": "..." }
GET  /api/events      server-sent queue/release events
```

The generated-site origin exposes only files from the current immutable release. The archive origin exposes selected retained releases; its host-only cookie pins each selected release for root-relative assets until the selection expires or is cleared.

## Verify the MVP

Install Chromium once for the production UI smoke test:

```powershell
npm run browser:install
```

Then run the verification gates in order:

```powershell
npm run typecheck
npm test
npm run build
npm run smoke:history
npm run smoke
```

The component tests cover the React control interface, hooks, focus behavior, archive preview, and failure recovery. The history smoke run checks enriched archive metadata, asynchronous thumbnail state transitions, thumbnail HTTP headers, archive selection, cookie isolation, expiry, pruning, and file serving. The main smoke run starts isolated production servers, verifies non-overlapping FIFO execution and automatic publication, checks generated-build isolation and built-client delivery, and exercises archive focus, details-before-view, search, filtering, and preview return in Chromium.

## Refactor rollback

The rollback target for the React control-interface refactor is the pre-refactor base commit `582b8f3`, not the parent of the Task 7 cutover commit. Keep the refactor history intact and deploy a checkout of `582b8f3` if a full rollback is required. On 2026-07-22, an isolated detached checkout of that commit passed a clean Docker image build, container start, control health check, and generated-site health check.

## Production boundary

Local development runs dependency installation and builds as restricted child processes in temporary workspaces, with install scripts disabled, a scrubbed environment, isolated npm configuration, and wall-clock limits.

The bundled production stack uses disposable Docker containers. Each generated build receives a read-only source mount, a size-limited in-memory workspace, explicit CPU/memory/process/time limits, no host credentials, no Docker socket, and no network during the frontend build. Dependency installation has temporary network access with package scripts disabled. Only a validated, size-limited `dist/` directory is copied back to the application.

The unprivileged application container keeps Chromium's sandbox enabled. `deploy/chromium-seccomp.json` is the verbatim Playwright v1.61.1 [official Docker seccomp profile](https://raw.githubusercontent.com/microsoft/playwright/v1.61.1/utils/docker/seccomp_profile.json); it retains Docker's default syscall policy while allowing the user-namespace operations Chromium needs. Compose applies that profile alongside `no-new-privileges`, a read-only root filesystem, and the `node` user. It drops every capability, then narrowly restores only `SYS_CHROOT`, which Chromium requires to establish its own sandbox; it does not grant `SYS_ADMIN`. Keep the profile tag aligned with the lockfile-pinned Playwright version.

The clean production scaling path is to replace the JSON `JobStore` with PostgreSQL and the in-process runner with Redis/BullMQ while retaining the same job and publishing interfaces. Serve the immutable control plane and generated site from separate domains.

## Deploy to the OVH VPS

The production configuration serves:

- `https://build.yathuarul.xyz` as the permanent prompt and queue interface;
- `https://live.yathuarul.xyz` as the mutable generated site;
- `https://history.yathuarul.xyz` as the interactive, view-only generation archive.

In Porkbun, add an `A` record named `history` pointing to `139.99.155.137`; the existing `build` and `live` records must also point to that address. Keep the OpenRouter settings in the repository-root `.env`; that file is transferred directly to `/etc/build-a-website-together/app.env` and is never included in Git or the application image.

Selecting a generation previews it in the archive origin while keeping the prompt control plane intact. Previews are interactive but view-only: prompting stays disabled until **Back to live** returns the frame to the mutable site. Archive artifacts expire once the retained release set exceeds either 100 releases or 5 GB.

From PowerShell on the deployment machine:

```powershell
.\scripts\deploy-vps.ps1
```

The script installs Docker and the firewall packages when needed, preserves runtime data across deployments, builds the application image, starts Caddy with automatic HTTPS, and verifies HTTPS for the control, live, and archive origins (including `?release=initial`). It retains the five latest application-source deployments. Generated-site releases have their own bounded retention inside `runtime/`.
