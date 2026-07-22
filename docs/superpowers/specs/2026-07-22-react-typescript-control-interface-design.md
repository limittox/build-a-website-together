# React and TypeScript Control Interface Design

**Date:** 2026-07-22  
**Status:** Approved for implementation planning

## Summary

Rewrite the permanent control interface from a single vanilla JavaScript file to a React and TypeScript application built with Vite. The Express server, build queue, OpenRouter agent, release publishing pipeline, and generated websites remain unchanged in responsibility.

The rewrite covers only the interface that surrounds the generated website: queue status, prompt submission, Generation Archive, archive preview, and live-preview controls. Generated websites remain arbitrary HTML, CSS, and JavaScript served inside the existing isolated iframe. The new client will be built alongside the current interface and replace it only after behavior, styling, accessibility, and production packaging reach parity.

## Goals

- Make the permanent control interface easier to understand, change, and test.
- Replace implicit DOM mutation and module-level mutable variables with typed, explicit React state.
- Preserve the current visual design and user-visible behavior.
- Preserve the separation between the durable control interface and untrusted generated websites.
- Keep Express and its existing HTTP/SSE APIs as the source of truth.
- Preserve automatic publication: accepted prompts still enter the shared queue and every completed build still goes live without preview or approval.
- Keep a simple rollback path until the React client has passed acceptance checks.

## Non-goals

- Rewriting the Express server, queue, agent, builder, publisher, or release-retention system.
- Converting generated websites to React or TypeScript.
- Adding authentication, accounts, billing, routing, Redux, a component library, or a CSS framework.
- Redesigning the interface or adding new product features during the migration.
- Changing public API semantics or the archive-origin security model.
- Introducing strict test-driven development. Tests are required before cutover, but implementation does not have to follow a test-first sequence.

## Chosen Migration Strategy

Build a parallel React client and perform an atomic cutover after feature parity. This is preferred over incremental React islands because the current interface is small enough to rewrite coherently, while its queue, SSE, history, preview, and focus behavior are coupled enough that two UI ownership models would add temporary complexity. A TypeScript-only modularization would improve type safety but would retain manual DOM synchronization and provide less value for future interface work.

The existing `public/` client remains the production entry point throughout development. The final cutover changes Express static delivery to the Vite output only after the new client passes all acceptance checks. The old implementation remains available in Git history for rollback.

## Architecture

### Responsibility boundaries

- **React client:** renders and coordinates the permanent control interface.
- **Express control server:** owns configuration, queue state, history data, prompt acceptance, SSE events, and production static delivery.
- **Generated-site server:** serves the live release and archived releases under their existing origins.
- **Generated website:** remains isolated inside an iframe and may use any frontend technology produced by the agent.
- **Shared contracts:** describe browser-safe request and response data without importing Node.js modules or server implementation details.

A failure in generated website JavaScript must not be able to crash or replace the control interface. The existing cross-origin iframe and archive-origin model remains intact.

### Proposed structure

```text
client/
  index.html
  vite.config.ts
  tsconfig.json
  src/
    main.tsx
    App.tsx
    api/
      control-api.ts
    components/
      AppHeader.tsx
      GeneratedSiteFrame.tsx
      PromptComposer.tsx
      QueueStatus.tsx
      GenerationPanel.tsx
      GenerationRow.tsx
      PreviewBanner.tsx
      ControlPlaneErrorBoundary.tsx
    hooks/
      useQueueEvents.ts
      useGenerationHistory.ts
      usePreviewSelection.ts
    styles/
      global.css

src/
  shared/
    contracts.ts
  agent/
  build/
  http/
  queue/
  releases/
  store/
```

`App` is the composition boundary. It owns the small amount of cross-feature coordination and passes focused values and callbacks to child components. No global state library or React context is introduced initially. If closely related state transitions become awkward during implementation, a local reducer in `App` or a hook is acceptable; introducing a new state-management dependency is not.

## Components

### `App`

Loads initial data, coordinates refreshes, owns panel-open state, and composes the interface. It derives the running job, queued-job count, connection label, and current iframe target from typed state rather than querying or mutating DOM nodes.

### `AppHeader` and `QueueStatus`

Render the brand/header area, connection marker, queue label, and current activity message. Queue labels preserve the existing rules: running work shows `Building`, queued work shows a count, an idle queue shows `Ready`, and a disconnected event stream shows `Reconnecting`.

### `GeneratedSiteFrame`

Renders the generated-site iframe using either the current live URL or selected archive URL. It does not inspect or manage generated-site contents.

### `PromptComposer`

Owns the draft prompt, autosizing textarea, keyboard shortcut, submission progress, and success/error message. It receives `maxPromptLength` from configuration. The draft is cleared only after `/api/prompts` accepts it. During archive preview, the input and submit button are disabled and the existing return-to-live message is shown.

### `GenerationPanel` and `GenerationRow`

Render the Generation Archive, empty/error state, published time, release status, current marker, expired state, selected state, and view action. Available generations are buttons; expired generations remain non-interactive articles. Refreshing history preserves focus by release ID where possible and otherwise moves focus to the nearest available row or the close button.

### `PreviewBanner`

Describes the selected generation and provides the `Back to live` action. Entering preview focuses this button. Returning live focuses the prompt input.

### `ControlPlaneErrorBoundary`

Catches unexpected React rendering errors and shows a small recovery screen with a reload action. It is a last-resort client safeguard; normal API and connection errors are handled by the relevant feature rather than thrown into the boundary.

## Shared Contracts and API Layer

Move browser-safe DTOs from the broader server type collection into `src/shared/contracts.ts`, including:

- `JobStatus`
- the public job shape, excluding `buildLog`
- control configuration response
- control state response
- release-history item and response
- prompt request and accepted response
- the `state_changed` event shape

Server-only types such as `Agent`, `BuildResult`, and persisted records that include private build logs remain in server modules. Both client and server import shared contracts so API changes fail type checking on both sides.

`client/src/api/control-api.ts` exposes typed operations for:

- `getConfig(signal)`
- `getState(signal)`
- `getHistory(signal)`
- `submitPrompt(prompt, signal)`

Components do not call `fetch` directly. The API layer checks `response.ok`, handles JSON and unexpected non-JSON error bodies, and normalizes failures into readable `Error` objects. Existing server-provided messages, including rate-limit and validation errors, take precedence over generic client messages.

Runtime schema validation is not added in this migration. The shared codebase, same-release client/server deployment, strict TypeScript checks, and integration tests provide sufficient protection for the current scope.

## State and Data Flow

### Initial load

1. `App` loads `/api/config`.
2. Once configuration is available, `/api/state` and `/api/history` load in parallel.
3. The live iframe URL is constructed from `publicSiteUrl` with `release=currentReleaseId` to select and cache-bust the current generation.
4. The prompt limit, queue state, history panel, and connection indicator render from typed data.
5. `useQueueEvents` opens an `EventSource` connection to `/api/events`.

Configuration failure leaves the interface shell visible and shows a persistent offline message. State and history have independent loading and error results.

### Server events and refresh coordination

`useQueueEvents` owns only the `EventSource` lifecycle and connection status. On `state_changed`, it asks `App` to refresh both control state and history. Opening or reconnecting the event stream triggers the same reconciliation so missed events do not leave the client stale.

The refresh coordinator deduplicates overlapping state requests and overlapping history requests. The server remains authoritative: the client may immediately report that a prompt was accepted into the queue, but it never marks a job running or published optimistically.

Native `EventSource` reconnection is retained. An event-stream error changes the status to `Reconnecting`; a later open event changes it back and starts a full refresh.

### Prompt submission

1. The composer trims the draft and ignores an empty submission.
2. It enters a submitting state and sends `POST /api/prompts`.
3. On acceptance, it clears and resizes the input, focuses it, reports the returned queue position, and refreshes state.
4. On failure, it preserves the draft and shows the normalized error.
5. Submission state ends independently of the subsequent state refresh, so a temporary refresh failure does not make the composer appear permanently busy.

The existing Ctrl+Enter and Command+Enter shortcut remains.

### Archive preview

`usePreviewSelection` owns the selected `ReleaseHistoryItem`.

- Selecting an available item builds `historySiteUrl?release=<releaseId>`, closes the panel, shows the preview banner, disables prompting, and focuses `Back to live`.
- If a new generation publishes while an archive is selected, queue and history data update but the iframe remains pinned to the selected release.
- `Back to live` clears the selection and builds a live URL using the newest known `currentReleaseId`, then focuses the prompt.
- If history temporarily fails while a preview is active, the selected preview remains active and `Back to live` remains available.
- If a selected release becomes expired during a later history refresh, it remains viewable only as long as the archive server continues serving the already-selected release. The client clearly marks it expired when present in refreshed history and always permits returning live; it never silently changes the iframe to another release.

React Router and URL-managed client navigation are unnecessary for this behavior and are not introduced.

## Error Handling and Resilience

Failures are isolated by feature:

- **Configuration:** show the interface shell and persistent offline message; prompting cannot proceed without its server-provided limit and public-site URL.
- **Queue state:** show the queue error/retry state without hiding history or an active preview.
- **History:** show a history error and retry automatically on the next `state_changed` event or SSE reconnection without disabling prompt submission in live mode. An active preview remains intentionally prompt-disabled but retains its `Back to live` escape path.
- **Prompt submission:** preserve the draft and expose the server or normalized client error.
- **SSE:** show `Reconnecting`, rely on native retry behavior, and reconcile all server state on reconnect.
- **Generated site:** allow its iframe to fail independently without affecting controls.
- **Unexpected React error:** show the error-boundary recovery screen.

Async effects and requests use `AbortController` during cleanup. Event listeners and `EventSource` instances are closed when their owning hook unmounts. Refresh errors are caught at their feature boundary, preventing unhandled promise rejections.

No backend endpoint behavior changes as part of the refactor. If implementation exposes a necessary API adjustment, it must remain backward-compatible with the existing client until cutover.

## Styling and Accessibility

The existing visual design is migrated into `client/src/styles/global.css` with only the selector adjustments required by React markup. This is a structural rewrite, not a redesign.

The implementation preserves:

- semantic form, button, article, time, and status elements;
- current accessible names and status messages;
- `aria-expanded` and panel visibility state;
- `aria-pressed` on selectable history rows;
- Escape-to-close behavior for the history panel;
- focus transfer to the panel close button when opened;
- focus restoration to the history toggle when dismissed with Escape;
- focus preservation across history refreshes;
- focus on `Back to live` when preview begins;
- focus on the prompt after returning live or successfully submitting;
- responsive desktop and mobile layouts.

## Build and Development Setup

Add React, React DOM, Vite, the React Vite plugin, React/DOM type packages, Vitest, React Testing Library, `user-event`, a DOM test environment, and `concurrently` so one development command can run Express and Vite together.

The scripts are separated by responsibility:

- `dev:server` runs the Express server through `tsx watch`.
- `dev:client` runs Vite.
- `dev` runs both processes.
- `build:server` compiles server TypeScript to `dist/server`.
- `build:client` builds Vite assets to `dist/client`.
- `build` runs both production builds.
- `typecheck` checks both client and server TypeScript projects.
- `test` runs client unit/component tests.
- existing smoke scripts remain available.

Vite proxies `/api` to the local Express control server in development. Generated live and history sites continue to use their configured local ports/origins. Production Express serves `dist/client` with the existing no-stale-shell caching behavior. The client build must not contain OpenRouter credentials or other server secrets.

The Docker build compiles both server and client artifacts, then copies compiled output and production runtime dependencies into the final image. The runtime command changes to the compiled server entry under `dist/server`. Existing runtime volumes, environment variables, health checks, generated-site serving, and Caddy routing remain unchanged.

## Testing Strategy

### Component and hook tests

Use Vitest, React Testing Library, and `user-event`. Mock the API module and `EventSource` boundary for deterministic tests. Required cases include:

- idle, queued, running, published, and published-error status rendering;
- initial loading and independent state/history failures;
- SSE connect, disconnect, reconnect, and refresh deduplication;
- successful prompt submission and queue-position messaging;
- prompt failure preserving the draft;
- Ctrl+Enter and Command+Enter submission;
- opening and closing the Generation Archive, including Escape behavior;
- available, current, selected, and expired generation rows;
- entering archive preview and disabling prompting;
- a live publication not replacing an active archive preview;
- returning to the newest live release;
- history failure while previewed retaining `Back to live`;
- required focus transitions and history-focus preservation;
- top-level error-boundary recovery.

### Existing and browser-level tests

Retain backend, deployment, and release-history smoke coverage. Update the existing history UI smoke test or add an equivalent browser-DOM smoke test for the Vite output. The critical browser journey is:

1. load the live generated site;
2. submit a prompt;
3. observe its queue state;
4. open Generation Archive;
5. select an older available generation;
6. verify prompting is disabled while previewing;
7. return to the newest live generation.

### Verification before cutover

The cutover requires all of the following:

- client and server type checks pass;
- client and server production builds pass;
- component tests pass;
- existing smoke tests pass;
- the critical browser journey passes against production builds;
- desktop and mobile layouts are manually checked;
- no OpenRouter key or server-only configuration appears in client assets;
- Docker builds and starts with both the control interface and generated-site origins healthy.

## Migration Sequence

1. Add shared browser-safe contracts without changing endpoint behavior.
2. Add the Vite/React/TypeScript client and production build configuration beside `public/`.
3. Implement the typed API layer, state hooks, and presentational components.
4. Migrate existing styling and accessibility/focus behavior.
5. Add component and browser smoke coverage.
6. Update Docker packaging to produce both client and server artifacts while retaining `public/` as Express's static root until the cutover commit.
7. Run the complete verification matrix.
8. Atomically switch Express static delivery from `public/` to `dist/client`.
9. Remove obsolete vanilla client files only after the React path has passed acceptance checks.

Implementation may divide these steps into smaller commits, but it must preserve a runnable state and must not cut production delivery over early.

## Acceptance Criteria

- The permanent control interface is implemented in React with strict TypeScript.
- The generated website remains isolated in the iframe and is not converted to React.
- The current appearance and responsive behavior are materially unchanged.
- Queue state, SSE updates, prompt submission, Generation Archive, preview pinning, expired entries, and focus behavior match the approved design.
- Prompting in live mode remains available when history alone fails and remains recoverable after a generated-site failure.
- Every accepted build continues to publish automatically.
- Express APIs retain their current semantics through cutover.
- Production builds generate `dist/server` and `dist/client`, and Docker serves both successfully.
- Required automated tests and smoke checks pass before the old client is removed.
