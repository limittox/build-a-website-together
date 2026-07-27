# Archive Details Back Navigation Design

## Problem

The generation-details view already renders a `Back to gallery` button, but the
control is inside the scrollable details column and uses unstyled browser
defaults. It is visually weak on desktop and can appear after the large preview
on narrow layouts. Users can therefore miss it and resort to closing and
reopening the archive modal to return to the generation grid.

## Goal

Provide a prominent, persistent way to return from any generation-details view
to the current archive grid without closing the modal.

## User Experience

When published or in-progress generation details are open, the modal header
shows a `← All generations` button next to the existing close button. It remains
visible above the scrollable details content on desktop and mobile.

Selecting it:

- returns to the generation grid inside the same modal;
- preserves the current search, status filter, and category filter;
- restores keyboard focus to the same logical generation card when it still
  exists, otherwise using the workspace's existing nearest-card/results
  fallback;
- does not change the currently previewed release.

The existing button inside the details column is removed so there is one
consistent navigation action.

## Component Design

`GenerationWorkspace` owns the navigation because it already owns selected
details state, focus restoration, filtering, and the modal header.

- Add a header-actions wrapper containing the conditional back button and the
  existing close button.
- Render the back button only while `detailsItem` exists.
- Reuse `closeDetails` for its click behavior.
- Remove `onClose` from `GenerationDetails` and
  `GenerationActivityDetails`; those presentation components no longer own
  archive navigation.

No server, API, history, queue, preview, or persistence contracts change.

## Visual Treatment

The header back action uses the existing dark modal palette with a visible
border, readable text, and acid-color hover/focus treatment. The actions remain
compact and wrap safely at narrow widths. The button does not rely on its arrow
alone; its text communicates the destination.

## Accessibility

- The visible label is `← All generations`; `aria-label="All generations"`
  keeps the accessible name concise.
- The control is a native button and participates in the existing modal focus
  trap.
- Returning to the grid keeps the established source-card focus restoration.
- Closing the modal with its close button or Escape remains unchanged.

## Verification

Regression tests will confirm:

- published details expose the header back action and no duplicate inline
  action;
- building and queued details expose the same action;
- selecting it returns to the filtered grid and restores source-card focus;
- preview selection does not change;
- close-button and Escape behavior remain unchanged;
- desktop and narrow production layouts keep the action visible.

The complete client test suite, typecheck, production build, and browser smoke
journey must pass before deployment.

## Acceptance Criteria

1. Open Archive and select any published, building, or queued generation.
2. `← All generations` is immediately visible in the modal header.
3. Select it and return to the existing filtered grid without closing the
   modal.
4. Focus returns to the same logical card when possible.
5. The selected live/archive preview remains unchanged.
