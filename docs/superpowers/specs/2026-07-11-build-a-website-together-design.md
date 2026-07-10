# Build a Website Together — MVP Design

## Summary

Build a globally shared website whose frontend can be rewritten by anonymous visitors through natural-language prompts. Prompts enter a strict FIFO queue. An OpenRouter-powered coding agent edits the current frontend source, builds it, and automatically publishes the result without preview or approval.

The generated website is allowed to break. A separate immutable control layer always retains the prompt composer and queue status, so later visitors can ask the agent to repair or replace a broken site.

## Product Decisions

- There is one globally shared generated website.
- Prompt submission is anonymous.
- Lightweight per-IP throttling limits queue flooding.
- Jobs run one at a time in FIFO order.
- Every completed job publishes automatically.
- Successful builds publish the generated static bundle.
- Failed builds publish a build-error page in the mutable website area.
- Failed source changes remain the canonical source so a later prompt can repair them.
- The mutable project is frontend-only: HTML, CSS, JavaScript or TypeScript, assets, frontend frameworks, and npm packages.
- Ordinary interactions inside the generated website are browser-local for the MVP. Only AI deployments are globally shared.
- The Superpowers TDD workflow is intentionally excluded at the user's request.

## Goals

1. Let any visitor describe a frontend change in plain language.
2. Show prompt position and processing state to all connected visitors.
3. Give the coding agent enough autonomy to inspect and rewrite a multi-file frontend.
4. Publish each result without a human gate.
5. Preserve promptability even when generated code crashes or fails to compile.
6. Keep OpenRouter credentials and the orchestration system outside the generated project's reach.
7. Keep a durable record of prompts, job outcomes, source versions, and published releases.

## Non-goals

- User accounts, billing, voting, moderation queues, or human approval.
- AI-generated backend routes, databases, server processes, or background workers.
- Real-time synchronization of ordinary in-page interactions.
- Multi-region or multi-worker horizontal scaling in the MVP.
- Guaranteeing that the generated site is functional, attractive, or appropriate.
- Preventing users from asking the agent to radically replace or intentionally break the generated frontend.

## Architecture

### 1. Immutable control plane

The control application owns:

- the permanent prompt composer;
- queue and job-history UI;
- prompt submission and rate limiting;
- durable FIFO job state;
- the OpenRouter API key and agent loop;
- source snapshots, build orchestration, and release selection;
- server-sent events notifying browsers when queue or release state changes.

The control UI renders the generated site inside an iframe. In local development the control plane and generated site use different ports. In production they should use separate origins, such as `app.example.com` and `site.example.com`.

The mutable site cannot replace the outer prompt UI. Secrets are never sent to either browser origin.

### 2. Mutable frontend project

The platform maintains one canonical frontend source directory. A small Vite starter is used only as the initial state; the agent may replace its structure and dependencies.

For each job, the worker:

1. copies canonical source into a fresh workspace;
2. starts an agent session scoped to that workspace;
3. lets the model list, read, write, and delete frontend files;
4. installs dependencies and invokes the project's build command;
5. promotes the edited workspace to canonical source regardless of build success;
6. creates a versioned release containing either the build output or an error page;
7. atomically updates the current-release pointer;
8. emits an event so every open browser reloads the generated-site iframe.

Production builds should run in disposable containers with CPU, memory, time, filesystem, and credential boundaries. The local MVP may use a temporary directory and a restricted process runner so it can run without a container platform.

### 3. OpenRouter coding agent

The control server calls OpenRouter's OpenAI-compatible chat-completions endpoint using a server-side bearer token. The model is configurable through an environment variable.

The model receives:

- the visitor's prompt as the task to fulfill;
- a system instruction describing the frontend-only workspace;
- the previous build error when one exists;
- file tools scoped to the temporary mutable workspace.

The available tools are:

- `list_files`
- `read_file`
- `write_file`
- `delete_file`
- `finish`

Tool implementations enforce workspace path boundaries. The model never receives a general host shell, control-plane source, environment variables, queue storage, or credentials. Dependency installation and builds are performed by the orchestrator after editing.

The agent loop has configurable turn, token, and wall-clock limits. Tool calls are processed sequentially to keep edits deterministic.

### 4. Queue and persistence

The MVP uses one durable on-disk job store and a single in-process worker. It is sufficient for many simultaneous visitors connected to one application instance while ensuring exactly one mutation runs at a time.

Job states are:

- `queued`
- `running`
- `published`
- `published_error`

Each job records its ID, prompt, timestamps, outcome summary, model, release ID, and bounded build log. On restart, an interrupted `running` job returns to the front of the queue.

The storage interface is kept separate from queue logic so it can later be replaced with PostgreSQL and Redis/BullMQ for horizontal scaling.

### 5. Publishing

Releases are immutable directories. A small atomic pointer file identifies the current release. The generated-site server resolves every request against that release and falls back to its `index.html` for client-side routing.

A successful release contains the static build directory. A failed release contains an escaped, readable build-error page. The outer control plane stays healthy in both cases.

Old releases and canonical source snapshots are retained during the MVP for inspection and future rollback tooling, although rollback is not exposed as a user-facing gate.

## User Experience

The generated site fills the viewport. The permanent composer floats above it near the bottom edge and includes:

- a multiline prompt field;
- a submit button;
- a compact queue count;
- the active job state;
- an expandable recent-history panel.

Submission immediately returns a job ID and queue position. Server-sent events keep all visitors synchronized. When a release changes, the iframe reloads with a cache-busting release ID.

The first-run mutable site is intentionally minimal and invites the first prompt.

## Prompt-Injection Boundary

Visitor prompts are supposed to control the mutable frontend, including replacing it completely. They are not rejected merely for overriding previous aesthetic or product instructions.

The security boundary is capability-based:

- agent file tools can reach only the copied mutable workspace;
- OpenRouter credentials stay in the control server;
- generated output runs on a separate origin;
- build processes receive no control-plane secrets;
- prompt length and submission frequency are bounded;
- dependency and build processes have time limits and should be containerized in production.

This protects the prompting system without restricting the creative content or stability of the generated site.

## Error Handling

- Missing OpenRouter configuration marks a job `published_error` and publishes a configuration error page.
- OpenRouter `429` and transient `5xx` responses are retried with bounded exponential backoff and `Retry-After` support.
- Invalid or repeated tool calls are returned to the model as tool errors until the turn limit is reached.
- Agent timeout, build timeout, install failure, or build failure publishes an error release.
- A dropped browser connection does not cancel its queued prompt.
- Server restart recovers durable jobs and the last release pointer.
- Queue-store corruption preserves the last published release and surfaces an operator error rather than deleting data.

## Testing and Verification

Implementation will not use test-first development. Before declaring the MVP complete, verification will cover:

- static type checking and production build;
- prompt validation and rate limiting;
- FIFO ordering and restart recovery;
- agent tool path containment;
- successful release publication;
- failed-build publication with prompt UI still reachable;
- iframe reload on release events;
- an end-to-end local demo using a deterministic mock agent;
- optional live OpenRouter smoke testing when an API key is available.

## MVP Success Criteria

The MVP is complete when two browser sessions can open the same generated site, submit anonymous prompts, observe shared queue progress, and see jobs run strictly one at a time. A mock or live OpenRouter agent must be able to modify the frontend and publish it automatically. A deliberately invalid edit must publish a build-error page while both sessions retain a working prompt composer for the next repair request.

## Future Extensions

- Container-native build workers and horizontally scaled Redis/PostgreSQL queueing.
- Browser screenshots, DOM summaries, and console logs as additional agent context.
- A generated-site shared-state API for explicitly collaborative applications.
- Image-generation and asset-search tools.
- Public version history, diffs, replay, rollback prompts, and forks.
- Cost-aware model routing and per-prompt usage display.
