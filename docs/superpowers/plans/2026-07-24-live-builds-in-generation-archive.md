# Live Builds in the Generation Archive Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Show running and queued website builds as interactive temporary entries in the generation archive, then replace them seamlessly with the published release.

**Architecture:** Keep the durable history API unchanged. Build a client-only discriminated archive-entry view model from `PublicJob[]` and `ReleaseHistoryItem[]`, filter and order that combined list, and render dedicated activity cards/details while keeping preview navigation release-only. Existing SSE state/history refreshes drive the transition.

**Tech Stack:** React 19, TypeScript, Vitest, Testing Library, Playwright smoke tests, existing CSS.

## Global Constraints

- Active entries are client-only; do not add queued/running values to `ReleaseHistoryItem` or `/api/history`.
- Order is running first, queued FIFO by `createdAt` then job ID, persisted releases newest first.
- A persisted release wins over an activity entry with the same `jobId`.
- Working/search/all-category filters include activity; Failed and specific-category filters exclude it.
- Activity details never expose `View generation`; preview selection remains `ReleaseHistoryItem`-only.
- Status is textual, animation honors `prefers-reduced-motion`, and live refreshes must not steal focus.
- Keep all existing archive focus trapping, focus recovery, preview pinning, and history-error behavior.
- The user explicitly requested recommendation-led execution without further questions and previously requested no TDD workflow. Implement each task, then add and run its regression tests.
- Do not change server, persistence, deployment, or OpenRouter contracts.

---

### Task 1: Compose and Filter Activity and Release Entries

**Files:**
- Create: `client/src/components/generations/archive-entries.ts`
- Create: `client/src/components/generations/archive-entries.test.ts`
- Modify: `client/src/components/generations/filter-generations.ts`
- Modify: `client/src/components/generations/filter-generations.test.ts`

**Interfaces:**
- Consumes: `PublicJob[]`, `ReleaseHistoryItem[]`, and existing `GenerationFilters`.
- Produces:

```ts
export interface ActivityArchiveEntry {
  kind: "activity";
  key: `job:${string}`;
  jobId: string;
  job: PublicJob;
  phase: "building" | "queued";
  queuePosition?: number;
}

export interface ReleaseArchiveEntry {
  kind: "release";
  key: `release:${string}`;
  jobId: string;
  release: ReleaseHistoryItem;
}

export type ArchiveEntry = ActivityArchiveEntry | ReleaseArchiveEntry;

export function composeArchiveEntries(
  jobs: PublicJob[],
  releases: ReleaseHistoryItem[],
): ArchiveEntry[];

export function archiveEntryTitle(entry: ArchiveEntry): string;

export function filterGenerations(
  entries: ArchiveEntry[],
  filters: GenerationFilters,
): ArchiveEntry[];
```

- [ ] **Step 1: Add the archive-entry adapter**

Create `archive-entries.ts` with the discriminated types above and this behavior:

```ts
import type {
  PublicJob,
  ReleaseHistoryItem,
} from "../../../../src/shared/contracts";

function compareJobs(left: PublicJob, right: PublicJob): number {
  return Date.parse(left.createdAt) - Date.parse(right.createdAt)
    || left.id.localeCompare(right.id);
}

export function archiveEntryTitle(entry: ArchiveEntry): string {
  if (entry.kind === "release") return entry.release.title;
  const normalized = entry.job.prompt.trim().replace(/\s+/gu, " ");
  const points = Array.from(normalized);
  return points.length <= 80 ? normalized : `${points.slice(0, 79).join("")}…`;
}

export function composeArchiveEntries(
  jobs: PublicJob[],
  releases: ReleaseHistoryItem[],
): ArchiveEntry[] {
  const releasedJobs = new Set(releases.map((release) => release.jobId));
  const running = jobs
    .filter((job) => job.status === "running" && !releasedJobs.has(job.id))
    .toSorted(compareJobs);
  const queued = jobs
    .filter((job) => job.status === "queued" && !releasedJobs.has(job.id))
    .toSorted(compareJobs);

  return [
    ...running.map((job): ActivityArchiveEntry => ({
      kind: "activity",
      key: `job:${job.id}`,
      jobId: job.id,
      job,
      phase: "building",
    })),
    ...queued.map((job, index): ActivityArchiveEntry => ({
      kind: "activity",
      key: `job:${job.id}`,
      jobId: job.id,
      job,
      phase: "queued",
      queuePosition: index + 1,
    })),
    ...releases.map((release): ReleaseArchiveEntry => ({
      kind: "release",
      key: `release:${release.releaseId}`,
      jobId: release.jobId,
      release,
    })),
  ];
}
```

- [ ] **Step 2: Generalize filtering without mutating input**

Update `filter-generations.ts` to accept `ArchiveEntry[]`:

```ts
export function filterGenerations(
  entries: ArchiveEntry[],
  filters: GenerationFilters,
): ArchiveEntry[] {
  const query = filters.query.trim().toLocaleLowerCase();
  const visible = entries.filter((entry) => {
    if (entry.kind === "activity") {
      return filters.status === "working"
        && filters.category === "all"
        && (!query || entry.job.prompt.toLocaleLowerCase().includes(query));
    }
    const release = entry.release;
    const matchesStatus = filters.status === "working"
      ? release.status === "published"
      : release.status === "published_error";
    const matchesCategory = filters.category === "all"
      || release.category === filters.category;
    const matchesQuery = !query || `${release.title}\n${release.prompt}`
      .toLocaleLowerCase().includes(query);
    return matchesStatus && matchesCategory && matchesQuery;
  });

  const activity = visible.filter(
    (entry): entry is ActivityArchiveEntry => entry.kind === "activity",
  );
  const releases = visible
    .filter((entry): entry is ReleaseArchiveEntry => entry.kind === "release")
    .toSorted((left, right) =>
      Date.parse(right.release.publishedAt) - Date.parse(left.release.publishedAt));
  return [...activity, ...releases];
}
```

Preserve `GenerationFilters`, category/status types, and default filters.

- [ ] **Step 3: Add composition and filter regression tests**

In `archive-entries.test.ts`, construct one running job, two queued jobs with identical timestamps and distinct IDs, completed jobs, and releases. Assert:

```ts
expect(composeArchiveEntries(jobs, releases).map((entry) => entry.key)).toEqual([
  "job:running",
  "job:queued-a",
  "job:queued-b",
  "release:release-new",
]);
```

Also assert:

```ts
expect(activityEntries.map((entry) =>
  entry.kind === "activity" ? entry.queuePosition : undefined,
)).toEqual([undefined, 1, 2]);
expect(entries.filter((entry) => entry.jobId === "published-job"))
  .toHaveLength(1);
```

Update `filter-generations.test.ts` to wrap existing releases with
`composeArchiveEntries([], releases)`. Add an activity fixture and assert:

```ts
expect(filterGenerations(entries, DEFAULT_GENERATION_FILTERS)
  .map((entry) => entry.key))
  .toEqual(["job:running", "job:queued", "release:newest", "release:working"]);

expect(filterGenerations(entries, {
  ...DEFAULT_GENERATION_FILTERS,
  status: "failed",
}).every((entry) => entry.kind === "release")).toBe(true);

expect(filterGenerations(entries, {
  ...DEFAULT_GENERATION_FILTERS,
  category: "website",
}).some((entry) => entry.kind === "activity")).toBe(false);

expect(filterGenerations(entries, {
  ...DEFAULT_GENERATION_FILTERS,
  query: "queued-only phrase",
}).map((entry) => entry.key)).toEqual(["job:queued"]);
```

Assert source arrays remain unmodified.

- [ ] **Step 4: Run focused tests and typecheck**

Run:

```powershell
npm run test:client -- --run client/src/components/generations/archive-entries.test.ts client/src/components/generations/filter-generations.test.ts
npm run typecheck
```

Expected: both test files pass and server/client typechecks exit 0.

- [ ] **Step 5: Commit**

```powershell
git add client/src/components/generations/archive-entries.ts client/src/components/generations/archive-entries.test.ts client/src/components/generations/filter-generations.ts client/src/components/generations/filter-generations.test.ts
git commit -m "feat: compose live archive entries"
```

---

### Task 2: Render Activity Cards and Details

**Files:**
- Create: `client/src/components/generations/GenerationActivityThumbnail.tsx`
- Create: `client/src/components/generations/GenerationActivityCard.tsx`
- Create: `client/src/components/generations/GenerationActivityCard.test.tsx`
- Create: `client/src/components/generations/GenerationActivityDetails.tsx`
- Create: `client/src/components/generations/GenerationActivityDetails.test.tsx`
- Modify: `client/src/components/generations/GenerationCard.tsx`
- Modify: `client/src/components/generations/GenerationCard.test.tsx`

**Interfaces:**
- Consumes: `ActivityArchiveEntry` and `ReleaseArchiveEntry` from Task 1.
- Produces:

```ts
interface ActivityCardProps {
  entry: ActivityArchiveEntry;
  onSelect: (entry: ActivityArchiveEntry) => void;
  onFocus: () => void;
}

interface ActivityDetailsProps {
  entry: ActivityArchiveEntry;
  headingRef: RefObject<HTMLHeadingElement | null>;
  onClose: () => void;
}
```

- `GenerationCard` adds `entryKey?: string` and always exposes `data-entry-id`.

- [ ] **Step 1: Add the activity thumbnail**

Create `GenerationActivityThumbnail.tsx`:

```tsx
interface Props {
  phase: "building" | "queued";
  large?: boolean;
}

export function GenerationActivityThumbnail({ phase, large = false }: Props) {
  return (
    <div
      className={`generation-thumbnail generation-activity-thumbnail${large ? " is-large" : ""}`}
      data-phase={phase}
      aria-hidden="true"
    >
      <span>{phase === "building" ? "Building preview" : "Waiting to build"}</span>
    </div>
  );
}
```

The visible card/details copy supplies the accessible status; keep the decorative
thumbnail out of the accessibility tree.

- [ ] **Step 2: Add the activity card**

Create `GenerationActivityCard.tsx`:

```tsx
export function GenerationActivityCard({
  entry,
  onSelect,
  onFocus,
}: ActivityCardProps) {
  const title = archiveEntryTitle(entry);
  const status = entry.phase === "building"
    ? "Building"
    : `Queued #${entry.queuePosition}`;
  return (
    <button
      type="button"
      className="generation-card generation-activity-card"
      data-entry-id={entry.key}
      data-entry-kind="activity"
      data-job-id={entry.jobId}
      aria-label={`${title} ${status}`}
      onClick={() => onSelect(entry)}
      onFocus={onFocus}
    >
      <GenerationActivityThumbnail phase={entry.phase} />
      <span className="generation-card-copy">
        <span className="generation-card-title">{title}</span>
        <span className="generation-card-meta">
          <span>Submitted</span>
          <time dateTime={entry.job.createdAt}>
            {new Intl.DateTimeFormat(undefined, {
              dateStyle: "medium",
              timeStyle: "short",
            }).format(new Date(entry.job.createdAt))}
          </time>
        </span>
        <span className="generation-badges">
          <span className="generation-badge" data-kind={entry.phase}>
            {status}
          </span>
        </span>
      </span>
    </button>
  );
}
```

- [ ] **Step 3: Add activity details**

Create `GenerationActivityDetails.tsx` with the same structural classes as
`GenerationDetails`:

```tsx
export function GenerationActivityDetails({
  entry,
  headingRef,
  onClose,
}: ActivityDetailsProps) {
  const title = archiveEntryTitle(entry);
  const status = entry.phase === "building" ? "Building" : "Queued";
  return (
    <section className="generation-details" aria-labelledby="generation-details-heading">
      <GenerationActivityThumbnail phase={entry.phase} large />
      <div className="generation-details-copy">
        <button type="button" onClick={onClose}>Back to gallery</button>
        <h2 id="generation-details-heading" ref={headingRef} tabIndex={-1}>{title}</h2>
        <p>Waiting for publication</p>
        <dl className="generation-details-facts">
          <div><dt>Build status</dt><dd>{status}</dd></div>
          {entry.phase === "queued" ? (
            <div><dt>Queue position</dt><dd>#{entry.queuePosition}</dd></div>
          ) : null}
          <div><dt>Availability</dt><dd>Not published yet</dd></div>
        </dl>
        <time dateTime={entry.job.createdAt}>
          {new Intl.DateTimeFormat(undefined, {
            dateStyle: "medium",
            timeStyle: "short",
          }).format(new Date(entry.job.createdAt))}
        </time>
        <h3>Prompt</h3>
        <p className="generation-prompt">{entry.job.prompt}</p>
      </div>
    </section>
  );
}
```

Do not render or accept an `onView` prop.

- [ ] **Step 4: Expose stable release entry identity**

Add `entryKey?: string` to `GenerationCard`. Set:

```tsx
data-entry-id={entryKey ?? `release:${item.releaseId}`}
data-entry-kind="release"
data-job-id={item.jobId}
```

Keep `data-release-id`, `aria-pressed`, accessible labels, and preview behavior
unchanged.

- [ ] **Step 5: Add component tests**

`GenerationActivityCard.test.tsx` must assert:

- Building and `Queued #2` are visible text and part of accessible names.
- `data-entry-kind`, `data-entry-id`, and `data-job-id` are present.
- click and focus callbacks fire exactly once.
- an 81-code-point prompt is rendered as 79 code points plus `…`.

`GenerationActivityDetails.test.tsx` must assert:

- Building has no queue-position fact.
- Queued shows `Queue position` and `#2`.
- both show `Not published yet`, submitted time, and the full prompt.
- no `View generation` button exists.
- Back to gallery calls `onClose`.

Extend `GenerationCard.test.tsx` to assert its new release identity attributes and
that existing preview semantics remain unchanged.

- [ ] **Step 6: Run focused tests and typecheck**

Run:

```powershell
npm run test:client -- --run client/src/components/generations/GenerationActivityCard.test.tsx client/src/components/generations/GenerationActivityDetails.test.tsx client/src/components/generations/GenerationCard.test.tsx
npm run typecheck
```

Expected: all component tests and typechecks pass.

- [ ] **Step 7: Commit**

```powershell
git add client/src/components/generations/GenerationActivityThumbnail.tsx client/src/components/generations/GenerationActivityCard.tsx client/src/components/generations/GenerationActivityCard.test.tsx client/src/components/generations/GenerationActivityDetails.tsx client/src/components/generations/GenerationActivityDetails.test.tsx client/src/components/generations/GenerationCard.tsx client/src/components/generations/GenerationCard.test.tsx
git commit -m "feat: render live build archive cards"
```

---

### Task 3: Integrate Live Entries with Workspace State and Focus

**Files:**
- Modify: `client/src/components/generations/GenerationGrid.tsx`
- Modify: `client/src/components/generations/GenerationWorkspace.tsx`
- Modify: `client/src/components/generations/GenerationWorkspace.test.tsx`
- Modify: `client/src/App.tsx`
- Modify: `client/src/App.test.tsx`

**Interfaces:**
- `GenerationWorkspace` adds `jobs: PublicJob[]`.
- `GenerationGrid` changes `items` and `onSelect` from `ReleaseHistoryItem` to
  `ArchiveEntry`.
- `GenerationWorkspace.onView` remains `(item: ReleaseHistoryItem) => void`.

- [ ] **Step 1: Render the discriminated grid**

Change `GenerationGrid` to use `ArchiveEntry[]`. Track focus by
`{ key: string; index: number }` and query `button[data-entry-id]`.

Render:

```tsx
{items.map((entry, index) => entry.kind === "activity" ? (
  <GenerationActivityCard
    key={entry.key}
    entry={entry}
    onSelect={onSelect}
    onFocus={() => {
      focusedCard.current = { key: entry.key, index };
    }}
  />
) : (
  <GenerationCard
    key={entry.key}
    entryKey={entry.key}
    item={entry.release}
    selected={selectedReleaseId === entry.release.releaseId}
    onSelect={() => onSelect(entry)}
    onFocus={() => {
      focusedCard.current = { key: entry.key, index };
    }}
  />
))}
```

Update same-card lookup to compare `card.dataset.entryId` with the tracked key.
Keep results-container fallback and intentional-focus-departure guards unchanged.

- [ ] **Step 2: Compose entries in the workspace**

Add `jobs` to `GenerationWorkspace` props. Replace `detailsReleaseId` with
`detailsEntryKey`. Compute:

```ts
const entries = useMemo(
  () => composeArchiveEntries(props.jobs, props.items),
  [props.items, props.jobs],
);
const visibleItems = useMemo(
  () => filterGenerations(entries, filters),
  [entries, filters],
);
const detailsItem = detailsEntryKey
  ? visibleItems.find((entry) => entry.key === detailsEntryKey)
  : undefined;
```

Store details source as:

```ts
{
  key: string;
  jobId: string;
  index: number;
}
```

When a selected key disappears, first look for a visible replacement with the same
`jobId`. If found, call `setDetailsEntryKey(replacement.key)` and do not run focus
recovery. If not found, clear details and apply the existing nearest-card/results
focus recovery using `data-entry-id`.

The details render must discriminate:

```tsx
{detailsItem?.kind === "activity" ? (
  <GenerationActivityDetails
    entry={detailsItem}
    headingRef={detailsHeading}
    onClose={closeDetails}
  />
) : detailsItem?.kind === "release" ? (
  <GenerationDetails
    item={detailsItem.release}
    headingRef={detailsHeading}
    onClose={closeDetails}
    onView={props.onView}
  />
) : (
  <GenerationGrid ... />
)}
```

`closeDetails` restores focus to the current entry with the same job ID, which
handles activity-to-release replacement.

Pass `entries.length` to empty-state accounting and `visibleItems.length` to the
result count.

- [ ] **Step 3: Wire jobs from App**

In `App.tsx`, pass the already-derived `jobs`:

```tsx
<GenerationWorkspace
  open={historyOpen}
  jobs={jobs}
  items={history.data?.items ?? []}
  ...
/>
```

Do not change API calls, SSE handling, preview selection, or iframe URL logic.

- [ ] **Step 4: Expand workspace integration tests**

Update the workspace test helper to default `jobs: []` and replace release-only
DOM helpers with:

```ts
function entryIds(): string[] {
  return Array.from(
    document.querySelectorAll(".generation-grid [data-entry-id]"),
  ).map((element) => element.getAttribute("data-entry-id") ?? "");
}
```

Add tests that assert:

1. a running job and two queued jobs render before releases with numbered queue badges;
2. search finds an activity prompt, Failed hides it, and a specific category hides it;
3. activity details show no View action and restore source-card focus;
4. rerendering from running job to its matching release keeps details open, changes
   Build status to `Working`, and reveals `View generation`;
5. a queued job disappearing without a release recovers the nearest card/results focus;
6. cloned queue-state refreshes do not steal focus from search, filters, cards, or details.

Keep all existing release-only focus, filter, preview, and error tests passing.

- [ ] **Step 5: Add an App-level SSE transition test**

In `App.test.tsx`, create state fixtures with one running and one queued `PublicJob`.
Open Archive and assert both activity cards. Then update the mocked state/history so
the running job is `published` and history contains its matching release, emit
`state_changed`, resolve both refreshes, and assert:

```ts
expect(screen.queryByRole("button", { name: /Building/ })).not.toBeInTheDocument();
expect(screen.getByRole("button", { name: /Published title/ })).toBeInTheDocument();
```

Also assert the generated-site iframe remains live and no preview selection occurs.

- [ ] **Step 6: Run focused tests and typecheck**

Run:

```powershell
npm run test:client -- --run client/src/components/generations/GenerationWorkspace.test.tsx client/src/App.test.tsx
npm run typecheck
```

Expected: workspace/App tests and typechecks pass without changing server contracts.

- [ ] **Step 7: Commit**

```powershell
git add client/src/components/generations/GenerationGrid.tsx client/src/components/generations/GenerationWorkspace.tsx client/src/components/generations/GenerationWorkspace.test.tsx client/src/App.tsx client/src/App.test.tsx
git commit -m "feat: show live builds in generation archive"
```

---

### Task 4: Style, Document, Smoke-Test, and Verify the Feature

**Files:**
- Modify: `client/src/styles/global.css`
- Modify: `scripts/smoke.mjs`
- Modify: `README.md`

**Interfaces:**
- Consumes: activity DOM attributes and accessible names from Tasks 2-3.
- Produces: production acceptance coverage for Building/Queued-to-release behavior.

- [ ] **Step 1: Style temporary activity entries**

Add styles adjacent to existing generation thumbnail/badge rules:

```css
.generation-activity-thumbnail {
  position: relative;
  isolation: isolate;
}
.generation-activity-thumbnail::before {
  position: absolute;
  inset: -35%;
  z-index: -1;
  content: "";
  background: conic-gradient(
    from 90deg,
    transparent,
    rgba(216, 255, 113, .28),
    transparent 45%
  );
  animation: generation-activity-pulse 2.4s linear infinite;
}
.generation-badge[data-kind="building"] { color: var(--acid); }
.generation-badge[data-kind="queued"] { color: #e5a97c; }
@keyframes generation-activity-pulse {
  to { transform: rotate(1turn); }
}
```

Inside the existing reduced-motion media query, add:

```css
.generation-activity-thumbnail::before { animation: none !important; }
```

Do not add animation to text or rely on the animation to communicate status.

- [ ] **Step 2: Extend the browser smoke journey**

Rework the browser-submitted job section of `scripts/smoke.mjs`:

1. submit `"paint a browser smoke garden"` through the UI;
2. immediately call `submit("queue a companion smoke observatory")`;
3. wait until `/api/state` reports the UI job as `running` and the companion as
   `queued`;
4. open Archive and locate:

```js
const buildingCard = workspace.locator(
  `button[data-entry-kind="activity"][data-job-id="${uiJob.id}"]`,
);
const queuedCard = workspace.locator(
  `button[data-entry-kind="activity"][data-job-id="${queuedJob.job.id}"]`,
);
```

5. assert the cards contain `Building` and `Queued #1`;
6. click the Building card, assert Build status `Building`, availability
   `Not published yet`, prompt text, and no `View generation`;
7. return to gallery and close Archive;
8. wait for both jobs to publish;
9. reopen Archive and wait for the UI job's release card;
10. assert its activity card is absent and the release card can open normal details.

Continue the existing Close/Escape, details-before-view, pinned-preview, search,
Failed-filter, and mobile checks. Update the final smoke log line to mention live
build visibility.

- [ ] **Step 3: Document the behavior**

In the README archive description, add:

```md
The archive also shows the running build and FIFO queued prompts immediately.
These temporary cards expose live status and prompt details, then become normal
screenshot cards after publication.
```

Keep deployment and verification command order unchanged.

- [ ] **Step 4: Run focused UI smoke verification**

Run:

```powershell
npm run build
npm run smoke
```

Expected: the production client builds and the browser smoke observes Building,
Queued, and published replacement states.

- [ ] **Step 5: Run the complete verification gate**

Run in order:

```powershell
npm run typecheck
npm test
npm run build
npm run smoke:history
npm run smoke
git diff --check origin/main...HEAD
git status --short
```

Expected:

- server/client typechecks exit 0;
- all Vitest and Node helper tests pass;
- both builds pass;
- history smoke remains unchanged and passes;
- browser smoke passes the live-build archive transition;
- no whitespace errors exist, and only the three intended Task 4 files are
  uncommitted before the task commit.

- [ ] **Step 6: Commit**

```powershell
git add client/src/styles/global.css scripts/smoke.mjs README.md
git commit -m "test: verify live builds in generation archive"
git status --short
```

Expected: commit succeeds and `git status --short` is empty.

---

## Final Acceptance

1. Open **Explore generations** while one prompt is building and another is queued.
2. Confirm Building appears first and queued prompts follow in FIFO order.
3. Search using text found only in a queued prompt.
4. Confirm Failed and specific-category filters hide unfinished work.
5. Open Building details and confirm there is no preview action.
6. Let the job publish without closing the popup; confirm details become the persisted release and **View generation** appears.
7. Confirm focus remains on the same logical entry or action through SSE refreshes.
8. Confirm archived preview selection and **Back to live** remain unchanged.
