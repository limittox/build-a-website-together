# Generation Archive Discovery Design

## Summary

Replace the current prompt-only Generations drawer with a searchable, visual archive workspace. Visitors can discover retained generations by screenshot, AI-generated title, build status, and a fixed category, inspect the original prompt, and deliberately open an older release in the existing archive preview.

The publishing path remains automatic. Every generated site becomes live before thumbnail capture begins, and a metadata or screenshot failure must never prevent publication or disable the permanent prompt interface.

## Product Decisions

- The archive opens as a large in-app workspace over the generated-site preview rather than as a narrow drawer or separate route.
- The default gallery shows working generations only, ordered newest first.
- Failed generations remain accessible through a separate `Failed` filter.
- Each new generation receives a short AI-generated title and exactly one category from `Game`, `Tool`, `Art`, `Website`, or `Experiment` as part of the existing agent run.
- Invalid or missing AI metadata falls back deterministically and never fails a build.
- Each retained release owns its manifest and thumbnail in a reserved system directory inside that release.
- Thumbnail capture is asynchronous, best effort, and limited to one release at a time.
- A card opens details first. The generated-site iframe changes only when the visitor chooses `View generation`.
- Existing archived-preview semantics remain unchanged: viewing an older release is read-only, does not change the global live release, and disables prompting until the visitor returns to live.
- Search and filtering run in the browser because the retained archive is bounded to approximately 100 releases.
- Popular sorting, featured generations, sharing, remixing, restoring source, accounts, and permanent retention are deferred.

## Goals

1. Make previous generations recognizable without reading every full prompt.
2. Let a visitor find a generation by title, prompt text, status, or broad content category.
3. Preserve the original prompt and publication details for context.
4. Keep failed and expired generations understandable without letting them dominate the default gallery.
5. Preserve immediate automatic publication and the reliability of the shared prompt plane.
6. Add bounded thumbnail work that is appropriate for the existing VPS deployment.
7. Keep legacy retained generations visible while backfilling their metadata and thumbnails safely.

## Non-goals

- Changing which release is globally live from the archive.
- Prompting against, restoring, forking, or remixing an archived release.
- User-created titles, tags, collections, favorites, or moderation workflows.
- Free-form AI categories or multiple tags.
- A dedicated public gallery route or stable share URLs.
- Popularity, view counts, ranking, recommendations, or featured content.
- Server-side full-text search, pagination, or a database-backed archive index.
- Guaranteed screenshots for releases that have expired under retention.
- Replacing the current release retention limits.

## Existing Behavior to Preserve

- `GET /api/history` is the source of retained publication history and marks releases as available or expired.
- Archived releases are served from the configured history origin and selected with a validated release ID.
- The live hostname ignores archive selection, and archive browsing never writes the current release pointer.
- `useGenerationHistory` retains the last good response and uses a dirty-bit trailing refresh so late requests cannot overwrite newer history.
- `usePreviewSelection` pins an archived preview across live publications and refreshes selected metadata by stable release ID.
- The existing `state_changed` server-sent event causes clients to reconcile queue state and history.
- Closing the current history UI or pressing Escape restores focus to the header toggle.
- Release pruning protects the seed and current release while enforcing count and byte ceilings.

## Architecture

### 1. Agent-produced metadata

Extend `AgentResult` with normalized archive metadata:

```ts
type GenerationCategory =
  | "game"
  | "tool"
  | "art"
  | "website"
  | "experiment";

interface GenerationMetadata {
  title: string;
  category: GenerationCategory;
}

interface AgentResult {
  summary: string;
  model: string;
  metadata: GenerationMetadata;
}
```

The OpenRouter agent still edits the frontend through the existing file tools. The `finish` tool gains `title` and `category` arguments alongside `summary`; there is no second model request. The tool schema requests all three fields, while runtime parsing remains tolerant so incomplete metadata cannot convert a successful edit into an error release.

The metadata normalizer is a pure boundary shared by real and mock agents:

- Collapse title whitespace and remove control characters.
- Accept a non-empty title of at most 80 Unicode code points.
- Ask the model for approximately two to six words, but enforce the length boundary rather than a brittle word-count rejection.
- If the title is absent or invalid, use the first six meaningful words of the normalized prompt, capped at 60 Unicode code points.
- If that fallback is empty, use `Untitled generation`.
- Accept only the five category enum values, case-normalized.
- Use `experiment` when the category is absent or invalid.

The visitor prompt remains untrusted input. It may determine the generated frontend, but it cannot change the metadata schema, add categories, or gain access to control-plane tools or secrets.

### 2. Release archive manifest

Every newly published release contains a system-owned `.archive/manifest.json`:

```ts
interface ReleaseArchiveManifestV1 {
  schemaVersion: 1;
  releaseId: string;
  jobId: string;
  prompt: string;
  title: string;
  category: GenerationCategory;
  status: "published" | "published_error";
  publishedAt: string;
  thumbnail: {
    state: "pending" | "ready" | "failed";
    updatedAt?: string;
    lastError?: string;
  };
}
```

The identity and descriptive fields are fixed at publication. Only the `thumbnail` subrecord changes afterward. Every manifest write uses a temporary sibling followed by rename so readers see either the previous complete document or the next complete document.

The reserved `.archive` directory is written after build output is copied, so generated files cannot impersonate system metadata. The generated-site server explicitly refuses requests under `/.archive/` before its single-page-app fallback. Manifests and diagnostic errors therefore remain internal even though they are stored with the release.

The prompt is duplicated into the manifest intentionally. This keeps retained release metadata self-contained and lets a retained directory remain understandable if job-store recovery is ever needed. It is not a secret and is already exposed to visitors through the archive API.

`ReleaseCatalog` continues to treat the whole release directory as the retention unit, so manifest and thumbnail bytes count toward the existing storage ceiling and are removed with the release.

### 3. Publication integration

The job runner normalizes metadata immediately after the agent completes. If agent execution fails before returning metadata, it builds fallback metadata from the job prompt.

The runner chooses one `publishedAt` timestamp and passes the job ID, prompt, normalized metadata, status, and timestamp to `Publisher.publish`. The publisher:

1. Promotes the editable source as it does today.
2. Creates the collision-resistant release directory.
3. Copies valid build output or writes the standard published-error page.
4. Writes the initial manifest with `thumbnail.state = "pending"`.
5. Atomically updates `current-release.json`.

The job store records the same release ID and timestamp next. After that durable record succeeds, the runner emits the normal state change, applies retention, and submits the retained release to the thumbnail worker. Thumbnail submission is fire-and-observe: it is not awaited by the job drain loop and cannot delay the next queued prompt.

Existing recovery remains authoritative if publication selection succeeds but the job record fails. A thumbnail is not required to make that recovery correct.

### 4. Manifest repository

Add a focused release archive repository responsible for:

- deriving the reserved manifest and thumbnail paths from a previously validated release ID;
- parsing and validating manifest version 1;
- atomically creating and updating manifests;
- materializing fallback manifests for retained legacy publications;
- returning an unavailable result when the release directory no longer exists;
- never exposing filesystem paths or stored thumbnail errors to API consumers.

Malformed or unsupported manifests are logged and treated as legacy data. One corrupt release must not fail the complete history response.

At startup, reconciliation compares retained release IDs with completed jobs. A retained legacy release with a matching job receives a fallback manifest using a prompt-derived title and `experiment` category. This is the only behavior difference for old generations: new generations use AI metadata, while old ones cannot be retroactively classified without another model request.

### 5. Thumbnail worker

Use the already installed Playwright Chromium support to create a bounded background worker.

- Concurrency is exactly one.
- The viewport is `960 x 600` with device scale factor 1.
- Output is a viewport-only JPEG at a moderate fixed quality; full-page screenshots are not required.
- Each capture uses a fresh browser context with downloads disabled and dialogs dismissed.
- Navigation waits for `DOMContentLoaded`, allows a short fixed rendering settle period, and has a hard overall timeout. It does not wait indefinitely for network idle.
- The worker captures both successful sites and the standard published-error page.
- A ready image is written as `.archive/thumbnail.jpg` through a temporary file and rename before the manifest changes to `ready`.
- A failed capture changes the manifest to `failed`, records a bounded internal diagnostic, logs the failure, and continues to the next release.
- Browser launch or process failure affects only the worker. A later item may restart the browser as needed.

The worker emits the existing `state_changed` event after a manifest reaches `ready` or `failed`. This reuses the client's proven history-refresh path rather than adding polling or another event protocol.

Startup never waits for screenshots. After the servers are listening, reconciliation queues retained manifests whose thumbnail is not ready, including newly materialized legacy manifests. Each non-ready release is attempted at most once per process lifetime. A failed thumbnail is therefore retried on a later restart without creating a tight retry loop.

The screenshot browser may load the configured archive origin and public assets required by the page. HTTP, HTTPS, and WebSocket requests to other loopback, RFC 1918, link-local, and cloud-instance metadata destinations are blocked. The browser runs under the unprivileged application service account with no persisted profile or application credentials.

If Chromium is absent or cannot start, publishing and server startup continue. The archive displays placeholders and production logs identify the installation problem.

### 6. History API

Extend `ReleaseHistoryItem`:

```ts
interface ReleaseHistoryItem {
  jobId: string;
  releaseId: string;
  prompt: string;
  title: string;
  category: GenerationCategory;
  status: "published" | "published_error";
  publishedAt: string;
  available: boolean;
  current: boolean;
  thumbnailState: "pending" | "ready" | "failed" | "unavailable";
  thumbnailUrl?: string;
}
```

`GET /api/history` continues to derive ordering, current selection, and completed-publication membership from durable job state. For an available release it merges validated manifest metadata. For unavailable, missing, legacy, malformed, or version-unsupported metadata it supplies deterministic fallback values rather than rejecting the request.

Only a ready thumbnail receives a URL. The URL is a same-origin control endpoint:

```text
GET /api/history/:releaseId/thumbnail
```

The endpoint validates the release ID with the existing restricted format, confirms catalog availability, and serves only the fixed `.archive/thumbnail.jpg` path. A ready image receives an explicit JPEG content type, `X-Content-Type-Options: nosniff`, and a one-year immutable cache policy because release IDs are unique and ready thumbnails are not replaced. Pending, failed, missing, and pruned images return 404 with `no-store` so a temporary absence is not cached.

Build logs, thumbnail diagnostics, filesystem paths, model names, and raw manifests are never returned.

## Archive Workspace Experience

### Entry and layout

The header's existing history toggle opens a modal-like archive workspace over the generated-site area. The workspace is large enough for a responsive grid while leaving the permanent control-plane identity and close path clear. It is not a new browser route and does not change or reload the iframe when opened.

The workspace contains:

1. A heading, short explanation, result count, and close button.
2. A search field.
3. A status choice with `Working` selected by default and `Failed` available explicitly.
4. Category filters for `All`, `Game`, `Tool`, `Art`, `Website`, and `Experiment`.
5. A responsive thumbnail grid.
6. An in-workspace details view for the selected card.

Results are always newest first in the MVP. No sort control is shown until there is a second meaningful order such as popularity.

### Search and filtering

The client receives the bounded history list once and derives visible results with React state and memoized selectors.

- Search is case-insensitive and matches normalized title plus complete original prompt.
- `Working` maps to `published`; `Failed` maps to `published_error`.
- The category filter applies after the status choice.
- Search and category filters combine with logical AND.
- Changing filters clears a details selection that is no longer visible.
- Opening the workspace again during the same page session preserves filters; a full reload resets to Working, All categories, and an empty search.

Expired releases stay discoverable under their original build status and category but are visibly marked unavailable. They cannot open the preview.

### Cards

Each card shows:

- a `16:10` thumbnail or designed state-specific placeholder;
- the short title;
- category;
- relative or concise publication time with a machine-readable timestamp;
- `Current`, `Failed`, or `Unavailable` badges when applicable.

Pending, failed-capture, and unavailable placeholders are visually distinct. A screenshot failure is not presented as a generation failure.

Cards are keyed by stable release ID. Keyboard focus is preserved by release ID when an asynchronous history refresh reorders or updates cards; if the focused release disappears, focus moves to the nearest available card or the results container using the current panel's tested behavior as the reference.

### Details and preview selection

Selecting a card opens details inside the workspace without changing the iframe. Details show a larger thumbnail or placeholder, complete original prompt, title, category, status, exact publication time, and availability.

An available card has `View generation`. Activating it uses the existing `usePreviewSelection` path, closes the workspace, and navigates the iframe to the archive origin for that release. An unavailable card explains that its retained files have expired and has no view action.

The existing archived-preview banner and `Back to live` action remain authoritative. Prompting is disabled while an older release is selected because prompts always modify current canonical source.

### Accessibility and responsive behavior

- Opening the workspace moves focus to its heading or search field after rendering.
- Escape and the close button return focus to the header toggle.
- Focus remains trapped within the modal workspace while it is open.
- Search and filters have visible labels, not placeholder-only names.
- Cards are semantic buttons with accessible names that include title, status, and availability.
- Status and thumbnail changes are not conveyed by color alone.
- The details view has a programmatic heading relationship.
- Desktop uses a multi-column grid; narrower layouts reduce columns; phones use one column and a full-width details surface.
- Reduced-motion preferences suppress nonessential workspace and card transitions.

## React Component Boundaries

- `GenerationWorkspace` owns overlay visibility, modal semantics, focus entry/return, Escape handling, and the overall layout.
- `GenerationToolbar` owns controlled search and filter inputs but not filtering rules.
- `filterGenerations` is a pure function for status, category, text matching, and newest-first ordering.
- `GenerationGrid` owns result announcements, empty states, and focus recovery across refreshed item sets.
- `GenerationCard` renders one summary and emits selection by release ID.
- `GenerationDetails` renders full metadata and emits the deliberate view action.
- `GenerationThumbnail` maps thumbnail states to the image or correct placeholder and handles an unexpected image-load failure locally.

`App` continues to own the actual preview selection and passes callbacks into the workspace. `useGenerationHistory` and `usePreviewSelection` retain their current request-race and stale-state protections.

## Data Flow

### New publication

1. A visitor prompt enters the existing FIFO queue.
2. The OpenRouter agent edits the frontend and returns summary, title, and category through `finish`.
3. The metadata normalizer validates the title and category or supplies fallbacks.
4. The normal build runs.
5. The publisher copies the build or writes the error page, creates the pending manifest, and atomically selects the release.
6. The job store records publication, making the release visible to history.
7. The normal state event refreshes connected clients; the new card initially has a pending placeholder.
8. Retention runs, then the thumbnail worker receives the release if it remains available.
9. The worker atomically writes the image and updates the manifest.
10. A state event refreshes history; the same release card gains its immutable thumbnail URL.

### Startup and legacy backfill

1. Normal runtime bootstrap and HTTP server startup complete.
2. Reconciliation reads completed jobs and retained release IDs.
3. Retained legacy releases receive fallback manifests.
4. All non-ready retained manifests enter the single-concurrency thumbnail queue.
5. Results update manifests and notify connected clients without delaying prompt processing.

### Archive browsing

1. The visitor opens the archive workspace; the client uses retained history data and refreshes if needed.
2. Client-side selectors apply status, category, search, and newest-first ordering.
3. Selecting a card changes only the details state.
4. `View generation` selects the release through the existing archive preview hook and closes the workspace.
5. The history origin validates and serves the retained release.
6. `Back to live` clears local preview selection and loads the newest known live release.

## Error Handling

- **Missing or invalid AI metadata:** publish with prompt-derived title and `experiment`.
- **Agent or build failure:** publish the existing error release with fallback metadata if necessary; classify it as failed history.
- **Initial manifest write failure:** fail before selecting the release, preserving the prior current release.
- **Manifest update failure after publication:** log it, retain the previous complete manifest, and continue serving the release.
- **Malformed or unknown manifest version:** log it and return safe fallback history metadata.
- **Chromium missing or launch failure:** mark attempts failed, use placeholders, and leave all core services available.
- **Navigation timeout, page crash, or screenshot write failure:** mark that thumbnail failed and continue the worker.
- **Release pruned before capture:** discard the queued item without error and report it unavailable on the next history refresh.
- **Thumbnail endpoint race:** return non-cacheable 404 until the ready manifest and file both exist.
- **History refresh failure:** preserve the last successful gallery and show a non-destructive error as the current hook does.
- **Thumbnail image-load failure in the browser:** replace only that image with the failed-capture placeholder.
- **Selected details item disappears:** close details and restore focus to the nearest result or results heading.
- **Archive release expires between details and view:** the history origin returns its existing archive-unavailable page; the next refresh marks the card unavailable.

## Security Boundary

- Generated code remains isolated on the live/history site origins and never executes on the control-plane origin.
- `.archive` system files are blocked from generated-site serving and are read only through validated server-side paths.
- Release IDs are validated before any manifest or image path is derived.
- Manifest parsers treat every field as untrusted and enforce schema version, enum, string length, timestamp, and release/job identity checks.
- React renders titles and prompts as text. No metadata field is inserted as HTML.
- Thumbnail responses serve only a fixed filename with a fixed image content type and `nosniff`.
- The capture browser has no user profile, stored cookies beyond its disposable archive context, application secrets, or control-plane origin access.
- Capture network rules deny other private and metadata-service destinations while allowing the exact archive origin and public page assets.
- Browser contexts and pages are closed in `finally` paths; timeouts and single concurrency bound resource consumption.
- Thumbnail diagnostics stay in internal manifests/logs and are bounded to prevent log or storage amplification.
- Existing prompt limits, rate limits, build isolation, file validation, release containment, iframe sandboxing, and automatic publication semantics remain in force.

## Configuration and Deployment

No new public hostname or database is required. The existing control, live, and history origins remain unchanged.

Production installation must include Playwright Chromium and its Linux system dependencies, using the repository's pinned Playwright version. The deployment documentation and script should perform the equivalent of:

```text
npx playwright install --with-deps chromium
```

The application process continues to run as its current unprivileged service user. Chromium data is ephemeral and must not be placed in a persisted browser profile.

Deployment order is:

1. Install application dependencies and the pinned Chromium runtime.
2. Build and test the control plane.
3. Restart the application normally.
4. Allow background reconciliation to backfill thumbnails after the service is healthy.

A missing browser is a degraded archive condition, not a failed deployment of the prompt or publication service. Operators can repair the Chromium installation and restart to retry non-ready thumbnails.

## Verification

### Unit and component tests

- OpenRouter `finish` metadata is returned through `AgentResult` without another completion request.
- Valid titles/categories survive normalization; missing, long, control-character, and invalid-category values use defined fallbacks.
- Mock-agent output conforms to the same metadata contract.
- Manifest creation and thumbnail-state updates are atomic and schema validated.
- Reserved `.archive` paths cannot be served by live or history origins.
- Legacy, malformed, unknown-version, missing, and pruned manifests produce correct fallback history items.
- Thumbnail URLs appear only for ready, available files.
- Thumbnail endpoint rejects malformed IDs and cannot traverse outside a release.
- Thumbnail worker is single-concurrency, closes contexts, times out, continues after failures, and emits state changes.
- Startup reconciliation materializes legacy manifests and attempts each non-ready retained release once.
- `filterGenerations` combines status, category, and case-insensitive title/prompt search and always orders newest first.
- Cards distinguish generation failure, screenshot failure, pending capture, current release, and unavailable artifacts.
- Details do not change the iframe until `View generation` is activated.
- Close and Escape restore focus; refreshed grids preserve or safely relocate focus by release ID.
- Last-good history data remains usable during a refresh failure.

### Integration and end-to-end tests

- Publish a successful release and prove the current pointer changes before its intentionally delayed screenshot completes.
- Observe the pending card become ready through the existing server-sent event path without polling.
- Publish a deliberately broken build, capture its error page, and find it only under `Failed` by default.
- Restart with retained pre-manifest releases and verify background fallback manifests and thumbnails appear.
- Simulate unavailable Chromium and verify prompts, builds, publication, live serving, and archive placeholders still work.
- Prune a queued legacy release and verify capture exits harmlessly while history marks it unavailable.
- Search by AI title and by words that appear only in the original prompt.
- Open details, view an older generation, receive a new live publication, and return to the newest live release.

### Production acceptance

- A new prompt publishes automatically and is usable before its card thumbnail appears.
- The archive defaults to working generations and exposes failed generations separately.
- The five fixed categories and title/prompt search produce expected results.
- A retained card opens details, then loads the exact release only after explicit confirmation.
- Legacy retained generations remain visible and progressively gain screenshots.
- Thumbnail capture does not cause sustained VPS CPU/memory pressure or block queued builds.
- Browser or screenshot failure leaves the permanent prompt plane and current generated site operational.

## Implementation Scope

This is one coherent implementation phase with four bounded work areas:

1. Agent metadata and manifest persistence.
2. Thumbnail capture, serving, and startup reconciliation.
3. Extended history contracts and fallback behavior.
4. Archive workspace React components, filtering, details, and accessibility.

These areas share the manifest and history contracts, so splitting them into separate independently shipped features would create temporary states that cannot deliver the approved gallery. The implementation plan may sequence them, but acceptance requires the complete vertical slice.

## Future Extensions

- Popular or trending sorting after trustworthy view events exist.
- Featured generations and curated collections.
- Stable public generation pages and sharing metadata.
- `Remix` or `Continue from here` after editable source snapshots can be restored safely.
- Multiple AI tags in addition to the fixed primary category.
- Pagination or a central index if retention grows substantially beyond the current bound.
