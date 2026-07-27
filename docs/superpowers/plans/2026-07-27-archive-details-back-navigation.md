# Archive Details Back Navigation Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make the Generation Archive’s return-to-grid action prominent and persistent in the modal header while preserving the current filters, preview, modal state, and focus-restoration behavior.

**Architecture:** `GenerationWorkspace` will own both levels of archive navigation: the global modal close action and the details-to-grid action. The two details components will become content-only views. The existing `closeDetails` state transition and focus-restoration path will remain the single behavior used by the new header action, so no API, server, persistence, or queue contracts change.

**Tech Stack:** React 19, TypeScript, CSS, Vitest, Testing Library, Playwright smoke tests.

## Global Constraints

- The user explicitly asked to ignore the superpowers TDD skill. Implement each task’s production change first, then add or update its regression tests.
- Keep the archive modal open when returning to the grid.
- Preserve the current search, status, and category filters.
- Preserve the selected website preview and do not invoke `onView`.
- Restore focus to the same logical generation card; retain the existing nearest-card/results fallback when that card disappears.
- Show exactly one visible `All generations` action in details mode for both release and activity entries.
- Keep the existing close-button and Escape-key behavior unchanged.
- Do not change server routes, shared contracts, history retention, queue behavior, or deployment configuration.
- Do not stage or modify the unrelated untracked `docs/website-improvement-ideas.md`.

---

## Task 1: Move Details Navigation into the Workspace Header

**Files:**

- Modify: `client/src/components/generations/GenerationDetails.tsx`
- Modify: `client/src/components/generations/GenerationActivityDetails.tsx`
- Modify: `client/src/components/generations/GenerationWorkspace.tsx`
- Modify: `client/src/components/generations/GenerationDetails.test.tsx`
- Modify: `client/src/components/generations/GenerationActivityDetails.test.tsx`
- Modify: `client/src/components/generations/GenerationWorkspace.test.tsx`
- Modify: `client/src/App.test.tsx`

- [ ] **Step 1: Remove navigation responsibility from published generation details**

In `GenerationDetails.tsx`, remove `onClose` from `Props`, remove it from the component arguments, and delete the inline `Back to gallery` button. The resulting interface and opening content should be:

```tsx
interface Props {
  item: ReleaseHistoryItem;
  headingRef: RefObject<HTMLHeadingElement | null>;
  onView: (item: ReleaseHistoryItem) => void;
}

export function GenerationDetails({ item, headingRef, onView }: Props) {
  return (
    <section className="generation-details" aria-labelledby="generation-details-heading">
      <GenerationThumbnail item={item} large />
      <div className="generation-details-copy">
        <h2 id="generation-details-heading" ref={headingRef} tabIndex={-1}>{item.title}</h2>
```

Leave the prompt, metadata, availability message, and `View generation` action unchanged.

- [ ] **Step 2: Remove navigation responsibility from activity details**

In `GenerationActivityDetails.tsx`, remove `onClose` from `ActivityDetailsProps`, remove it from the destructured arguments, and delete the inline `Back to gallery` button:

```tsx
export interface ActivityDetailsProps {
  entry: ActivityArchiveEntry;
  headingRef: RefObject<HTMLHeadingElement | null>;
}

export function GenerationActivityDetails({
  entry,
  headingRef,
}: ActivityDetailsProps) {
```

Leave building/queued status, queue position, submitted time, and prompt rendering unchanged.

- [ ] **Step 3: Add the persistent header action in `GenerationWorkspace`**

Replace the standalone close button in `.generation-workspace-header` with an actions container. Render the back action only when `detailsItem` exists and route it through the existing `closeDetails` function:

```tsx
<div className="generation-workspace-actions">
  {detailsItem ? (
    <button
      className="generation-back-button"
      type="button"
      aria-label="All generations"
      onClick={closeDetails}
    >
      <span aria-hidden="true">←</span>
      All generations
    </button>
  ) : null}
  <button
    className="close-button"
    type="button"
    aria-label="Close archive"
    onClick={() => props.onClose("button")}
  >
    ×
  </button>
</div>
```

Do not create a second state transition. `closeDetails` already:

1. records the selected job ID and visible index;
2. clears the details selection and snapshots;
3. lets the existing layout effect restore focus to the original card, nearest card, or results region.

Remove `onClose={closeDetails}` from both child render sites:

```tsx
<GenerationActivityDetails
  entry={detailsItem}
  headingRef={detailsHeading}
/>
```

```tsx
<GenerationDetails
  item={detailsItem.release}
  headingRef={detailsHeading}
  onView={props.onView}
/>
```

- [ ] **Step 4: Update the content-component tests**

In `GenerationDetails.test.tsx`:

- remove the `onClose` mock and prop from `renderDetails`;
- remove the now-unused navigation setup;
- add an assertion that content details do not render their own return action:

```tsx
expect(screen.queryByRole("button", { name: "Back to gallery" })).not.toBeInTheDocument();
expect(screen.queryByRole("button", { name: "All generations" })).not.toBeInTheDocument();
```

In `GenerationActivityDetails.test.tsx`:

- remove the `onClose` mock and prop from `renderDetails`;
- replace `does not offer a View action and returns to the gallery` with a content-only test;
- assert that neither `View generation` nor an inline return action is present.

```tsx
it("does not own preview or gallery navigation actions", () => {
  renderDetails(entry("building"));

  expect(screen.queryByRole("button", { name: "View generation" })).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Back to gallery" })).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "All generations" })).not.toBeInTheDocument();
});
```

Remove unused `userEvent` and `vi` imports from either file after the mock/click removal.

- [ ] **Step 5: Update workspace regressions around the new action**

In `GenerationWorkspace.test.tsx`, replace details-mode queries for `Back to gallery` with `All generations`, including publication-transition, publication-gap, and cloned-refresh focus tests.

Strengthen the existing activity-details test so it proves the full navigation contract:

```tsx
expect(screen.getByRole("dialog", { name: "Explore generations" })).toBeInTheDocument();
expect(screen.getByRole("button", { name: "All generations" })).toBeInTheDocument();
expect(screen.queryByRole("button", { name: "Back to gallery" })).not.toBeInTheDocument();

await user.click(screen.getByRole("button", { name: "All generations" }));

expect(screen.getByRole("dialog", { name: "Explore generations" })).toBeInTheDocument();
expect(screen.getByRole("button", { name: /Build live details Building/ })).toHaveFocus();
expect(screen.queryByRole("button", { name: "All generations" })).not.toBeInTheDocument();
```

Add or extend a published-generation test to establish all of the following:

- the grid has no `All generations` action before details open;
- published details have exactly one `All generations` action;
- there is no duplicate `Back to gallery` action;
- clicking the action leaves the dialog open;
- the current filtered result set is unchanged;
- focus returns to the selected card;
- `onView` has not been called.

Use the existing filter helpers and fixtures rather than introducing a new test harness. Keep the existing tests for:

- source-card replacement after publication;
- nearest-card/results focus fallback;
- cloned release/activity refreshes not stealing focus;
- close-button and Escape behavior.

- [ ] **Step 6: Update the application-level preview preservation test**

In `App.test.tsx`, change the state-first publication journey to click the header action:

```tsx
await user.click(screen.getByRole("button", { name: "All generations" }));
expect(screen.getByRole("dialog", { name: "Explore generations" })).toBeInTheDocument();
```

Keep the existing assertions that the published card returns with `aria-pressed="false"`, the queued card remains present, the shared-site iframe keeps the same live release URL, and no `Back to live` preview banner appears. This verifies that returning to the grid changes archive navigation only.

- [ ] **Step 7: Run the focused component and app checks**

Run:

```powershell
npm run test:client -- --run client/src/components/generations/GenerationDetails.test.tsx client/src/components/generations/GenerationActivityDetails.test.tsx client/src/components/generations/GenerationWorkspace.test.tsx client/src/App.test.tsx
npm run typecheck
```

Expected:

- all named Vitest files pass;
- TypeScript reports no removed-prop or unused-import errors;
- no test still relies on `Back to gallery`.

- [ ] **Step 8: Commit Task 1**

Review the scoped diff, stage only the seven Task 1 files, and commit:

```powershell
git diff -- client/src/components/generations/GenerationDetails.tsx client/src/components/generations/GenerationActivityDetails.tsx client/src/components/generations/GenerationWorkspace.tsx client/src/components/generations/GenerationDetails.test.tsx client/src/components/generations/GenerationActivityDetails.test.tsx client/src/components/generations/GenerationWorkspace.test.tsx client/src/App.test.tsx
git add -- client/src/components/generations/GenerationDetails.tsx client/src/components/generations/GenerationActivityDetails.tsx client/src/components/generations/GenerationWorkspace.tsx client/src/components/generations/GenerationDetails.test.tsx client/src/components/generations/GenerationActivityDetails.test.tsx client/src/components/generations/GenerationWorkspace.test.tsx client/src/App.test.tsx
git commit -m "fix: add persistent archive back navigation"
```

---

## Task 2: Style and Verify the Header Navigation End to End

**Files:**

- Modify: `client/src/styles/global.css`
- Modify: `scripts/smoke.mjs`

- [ ] **Step 1: Style the workspace header actions**

Add the following rules near the existing `.generation-workspace-header` and `.close-button` rules:

```css
.generation-workspace-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: flex-end;
  gap: .6rem;
}

.generation-back-button {
  display: inline-flex;
  align-items: center;
  gap: .45rem;
  min-height: 2rem;
  border: 1px solid rgba(216, 255, 113, .45);
  border-radius: 999px;
  padding: .45rem .75rem;
  color: var(--acid);
  background: rgba(216, 255, 113, .08);
  font-size: .72rem;
  font-weight: 700;
}

.generation-back-button:hover,
.generation-back-button:focus-visible {
  border-color: var(--acid);
  background: rgba(216, 255, 113, .15);
}
```

Inside the existing `@media (max-width: 720px)` block, keep the action visible and comfortably tappable:

```css
.generation-workspace-header { align-items: center; }
.generation-workspace-actions { flex: 0 0 auto; }
.generation-back-button { min-height: 2.25rem; }
```

Do not make the details content itself sticky or independently scroll the header; the workspace grid already keeps its header outside the scrolling `.generation-details` row.

- [ ] **Step 2: Update the desktop smoke journey**

In `scripts/smoke.mjs`, replace the building-details `Back to gallery` interaction with assertions for the new header action:

```js
const allGenerationsButton = workspace.getByRole("button", { name: "All generations" });
assert.equal(
  await allGenerationsButton.count(),
  1,
  "Details should expose one persistent All generations action.",
);
assert.equal(
  await allGenerationsButton.isVisible(),
  true,
  "The All generations action should be visible in the archive header.",
);
assert.equal(
  await workspace.getByRole("button", { name: "Back to gallery" }).count(),
  0,
  "Details should not render the former buried return action.",
);
await allGenerationsButton.click();
await workspace.waitFor();
assert.equal(
  await buildingCard.evaluate((button) => button === document.activeElement),
  true,
  "Returning to the grid should restore the source generation card focus.",
);
```

The dialog must still exist after the click. Continue the existing close-button and Escape checks unchanged.

- [ ] **Step 3: Add a narrow-viewport smoke assertion**

After `page.setViewportSize({ width: 390, height: 844 })`, reopen the archive, select a known published generation card by its `data-release-id`, and verify:

```js
const mobileWorkspace = page.getByRole("dialog", { name: "Explore generations" });
await archiveToggle.click();
await mobileWorkspace.waitFor();
const mobileCard = mobileWorkspace.locator(
  `button[data-entry-kind="release"][data-release-id="${repairResult.job.releaseId}"]`,
);
assert.equal(await mobileCard.count(), 1);
await mobileCard.click();
const mobileAllGenerations = mobileWorkspace.getByRole("button", {
  name: "All generations",
});
assert.equal(
  await mobileAllGenerations.isVisible(),
  true,
  "The All generations action should remain visible at 390px.",
);
await mobileAllGenerations.click();
assert.equal(await mobileCard.isVisible(), true);
await mobileWorkspace.getByRole("button", { name: "Close archive" }).click();
await mobileWorkspace.waitFor({ state: "detached" });
```

If the smoke journey still has a non-default search/status filter active at this point, reset it before locating `mobileCard`, or choose the known generation that matches the retained filter. Do not weaken the feature’s filter-preservation behavior to simplify the smoke test.

- [ ] **Step 4: Run the focused build and smoke checks**

Run:

```powershell
npm run build
npm run smoke
npm run typecheck
```

Expected:

- the production bundle builds;
- the Playwright smoke journey finds one header action on desktop and mobile;
- returning to the grid restores source focus and leaves the modal open;
- TypeScript passes.

- [ ] **Step 5: Run the complete verification gate**

Run:

```powershell
npm test
npm run build
npm run smoke:history
npm run smoke
git diff --check origin/main...HEAD
git status --short
```

Expected:

- the full unit/integration suite passes;
- both smoke suites pass;
- the production build passes;
- `git diff --check` reports no whitespace errors;
- `git status --short` lists only the expected Task 2 changes plus the pre-existing unrelated untracked ideas document.

- [ ] **Step 6: Commit Task 2**

Stage only the stylesheet and smoke test, then commit:

```powershell
git add -- client/src/styles/global.css scripts/smoke.mjs
git commit -m "test: verify archive details back navigation"
```

---

## Final Acceptance

- [ ] Published details show one prominent `← All generations` action in the modal header.
- [ ] Building and queued details show the same action.
- [ ] The former inline `Back to gallery` button is absent.
- [ ] The action is visible at desktop and 390 px viewport widths.
- [ ] Clicking it returns to the existing filtered grid without closing the archive.
- [ ] Focus returns to the same logical card or the existing fallback target.
- [ ] The currently previewed website does not change.
- [ ] Close-button and Escape behavior remain unchanged.
- [ ] Full tests, typecheck, production build, and both smoke suites pass.
- [ ] After deployment, repeat the desktop and narrow live-browser journeys against `https://build.yathuarul.xyz`.
