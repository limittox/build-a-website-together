# Live Builds in the Generation Archive

## Goal

Show queued and running website builds in the **Explore generations** popup immediately, before they become published releases. The archive remains the single shared timeline: active work appears first and turns into the normal persisted generation entry after publication.

## Scope

This is a client-side feature. The control state already exposes every job and is refreshed through the existing server-sent event flow. The durable history API remains limited to published releases.

The feature covers:

- the one running job;
- every queued job;
- live status and queue position;
- prompt search and Working/Failed filtering;
- temporary details without a preview action;
- replacement by the published archive entry.

It does not add cancellation, queue reordering, progress percentages, or server/API contracts.

## Data Model and Composition

Add a client-only discriminated archive view model:

- `release`: wraps a `ReleaseHistoryItem`;
- `activity`: wraps a queued or running `PublicJob` plus its derived queue position.

`App` passes the current jobs into `GenerationWorkspace`. The workspace builds one ordered list:

1. the running job, if present;
2. queued jobs in FIFO order by creation time, with job ID as a stable tie-breaker;
3. persisted releases in their existing newest-first order.

Activity entries use `job:<jobId>` as their stable UI identity. Release entries retain the release ID and job ID. If an active job and a release with the same job ID are briefly present during crossed refreshes, the release wins so the popup never renders duplicates.

No synthetic release IDs or fake history records are sent through preview-selection code.

## Filtering and Counts

Activity entries behave as unfinished Working generations:

- the **Working** status filter includes queued and running entries;
- the **Failed** filter excludes them;
- search matches their original prompt;
- the **All categories** filter includes them;
- a specific category filter excludes them because classification is unavailable until publication.

The result count includes every visible activity and release entry. Empty-state messages continue to depend on the selected filters.

## Cards and Details

Activity cards are interactive and visually consistent with generation cards, but clearly temporary:

- the prompt supplies the temporary title;
- the preview area shows a neutral animated placeholder;
- the running job has a textual **Building** badge;
- queued jobs have **Queued #N** badges;
- accessible names include the live status;
- submitted time replaces publication date;
- no category is claimed before the agent classifies the release.

Clicking an activity card opens details showing:

- full prompt;
- **Building** or **Queued** status;
- queue position for queued work;
- submitted time;
- **Not published yet** availability.

Activity details do not render **View generation**. Closing details restores focus to the source card.

When the selected activity publishes and its release appears, selection follows the shared job ID into the persisted release details. The normal **View generation** action then becomes available without requiring the user to close and reopen the popup. If the activity disappears without a corresponding release, the existing nearest-card/results focus recovery applies.

## Live Updates and Failure Behavior

The existing `state_changed` SSE refresh updates both queue state and history. No new event type or polling loop is introduced.

Queue and history requests may complete in either order. Composition always prefers a persisted release for a duplicate job ID, which makes the transition idempotent. A queue refresh failure does not block persisted history; the existing control notice continues to communicate the stale/unavailable queue state.

## Components

Keep server contracts unchanged and add focused client boundaries:

- an archive-entry adapter/composition helper for ordering and deduplication;
- filtering support for the discriminated view model;
- an activity card/thumbnail presentation;
- activity-aware details;
- workspace selection keyed by archive-entry identity and job ID.

Persisted release cards, preview selection, and the history iframe continue to accept only `ReleaseHistoryItem`.

## Accessibility and Motion

- Every activity card is a real button.
- Status is conveyed by text, not color or animation alone.
- The placeholder animation honors `prefers-reduced-motion`.
- Existing dialog focus trapping and recovery rules apply to activity cards.
- Live queue changes do not steal focus from the search field, filters, cards, or open details.
- The archive result count updates without adding a second assertive live region.

## Verification

Component and helper tests will cover:

- running-first and FIFO queued ordering;
- release-over-activity deduplication by job ID;
- Working, Failed, category, and prompt-search behavior;
- Building and numbered Queued labels and accessible names;
- activity details without **View generation**;
- active-to-published details replacement;
- focus preservation during live updates;
- unchanged persisted-release preview behavior.

The production browser smoke journey will open the archive while a controlled job is running, confirm the Building card and details, then confirm that the same job becomes a normal release entry after publication.

The complete verification gate remains:

```powershell
npm run typecheck
npm test
npm run build
npm run smoke:history
npm run smoke
```
