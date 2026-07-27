import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type {
  PublicJob,
  ReleaseHistoryItem,
} from "../../../../src/shared/contracts";
import {
  composeArchiveEntries,
  type ArchiveEntry,
} from "./archive-entries";
import {
  DEFAULT_GENERATION_FILTERS,
  filterGenerations,
} from "./filter-generations";
import { GenerationActivityDetails } from "./GenerationActivityDetails";
import { GenerationDetails } from "./GenerationDetails";
import { GenerationGrid } from "./GenerationGrid";
import { GenerationToolbar } from "./GenerationToolbar";

interface Props {
  open: boolean;
  jobs: PublicJob[];
  items: ReleaseHistoryItem[];
  loading: boolean;
  error?: string;
  previewReleaseId?: string;
  onClose: (reason: "button" | "escape") => void;
  onView: (item: ReleaseHistoryItem) => void;
}

function focusableElements(container: HTMLElement): HTMLElement[] {
  return Array.from(container.querySelectorAll<HTMLElement>("button, input, [tabindex]"))
    .filter((element) => {
      if (element.hasAttribute("hidden")) return false;
      if (element instanceof HTMLButtonElement || element instanceof HTMLInputElement) {
        return !element.disabled;
      }
      return element.getAttribute("tabindex") !== "-1";
    });
}

export function GenerationWorkspace(props: Props) {
  const [filters, setFilters] = useState(DEFAULT_GENERATION_FILTERS);
  const [detailsEntryKey, setDetailsEntryKey] = useState<string>();
  const workspace = useRef<HTMLElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const detailsHeading = useRef<HTMLHeadingElement>(null);
  const wasOpen = useRef(false);
  const restoreDetailsFocus = useRef<{
    jobId: string;
    index: number;
  } | undefined>(undefined);
  const detailsSource = useRef<{
    key: string;
    jobId: string;
    index: number;
  } | undefined>(undefined);
  const detailsSnapshot = useRef<ArchiveEntry | undefined>(undefined);
  const focusInsideWorkspace = useRef(false);
  const entries = useMemo(
    () => composeArchiveEntries(props.jobs, props.items),
    [props.items, props.jobs],
  );
  const visibleItems = useMemo(
    () => filterGenerations(entries, filters),
    [entries, filters],
  );
  const visibleDetailsItem = detailsEntryKey
    ? visibleItems.find((entry) => entry.key === detailsEntryKey)
    : undefined;
  const selectedJobId = detailsSource.current?.jobId;
  const selectedJob = selectedJobId
    ? props.jobs.find((job) => job.id === selectedJobId)
    : undefined;
  const selectedSnapshot = detailsSnapshot.current?.kind === "activity"
    ? detailsSnapshot.current
    : undefined;
  const snapshotMatchesFilters = selectedSnapshot
    ? filterGenerations([selectedSnapshot], filters).length > 0
    : false;
  const matchingReleaseExists = selectedJobId
    ? entries.some((entry) =>
        entry.kind === "release" && entry.jobId === selectedJobId)
    : false;
  const terminalJobHasRelease = Boolean(
    (selectedJob?.status === "published" || selectedJob?.status === "published_error")
    && selectedJob.releaseId?.trim(),
  );
  const awaitingRelease = Boolean(
    detailsEntryKey
    && !visibleDetailsItem
    && selectedSnapshot?.jobId === selectedJobId
    && snapshotMatchesFilters
    && terminalJobHasRelease
    && !matchingReleaseExists
    && props.loading
    && props.error === undefined,
  );
  const detailsItem = visibleDetailsItem
    ?? (awaitingRelease ? detailsSnapshot.current : undefined);

  useEffect(() => {
    if (!props.open) {
      setDetailsEntryKey(undefined);
      restoreDetailsFocus.current = undefined;
      detailsSource.current = undefined;
      detailsSnapshot.current = undefined;
    }
  }, [props.open]);

  useEffect(() => {
    if (visibleDetailsItem) detailsSnapshot.current = visibleDetailsItem;
  }, [visibleDetailsItem]);

  useEffect(() => {
    if (props.open && !wasOpen.current) heading.current?.focus();
    wasOpen.current = props.open;
  }, [props.open]);

  useEffect(() => {
    if (props.open && detailsItem) detailsHeading.current?.focus();
  }, [detailsItem?.key, props.open]);

  useLayoutEffect(() => {
    const restore = restoreDetailsFocus.current;
    if (!props.open || detailsItem || !restore || !workspace.current) return;
    const cards = Array.from(
      workspace.current.querySelectorAll<HTMLButtonElement>("button[data-entry-id]"),
    );
    const source = cards.find((button) => button.dataset.jobId === restore.jobId);
    const nearest = cards[restore.index] ?? cards.at(-1);
    const results = workspace.current.querySelector<HTMLElement>(".generation-results");
    (source ?? nearest ?? results)?.focus();
    restoreDetailsFocus.current = undefined;
  }, [detailsItem, props.open]);

  useLayoutEffect(() => {
    if (!props.open || !detailsEntryKey || visibleDetailsItem || !workspace.current) return;
    const source = detailsSource.current;
    const replacement = source
      ? visibleItems.find((entry) => entry.jobId === source.jobId)
      : undefined;
    if (replacement) {
      detailsSnapshot.current = replacement;
      setDetailsEntryKey(replacement.key);
      return;
    }
    if (awaitingRelease) return;

    setDetailsEntryKey(undefined);
    detailsSource.current = undefined;
    detailsSnapshot.current = undefined;
    if (!focusInsideWorkspace.current) return;

    const cards = Array.from(
      workspace.current.querySelectorAll<HTMLButtonElement>("button[data-entry-id]"),
    );
    const target = cards[source?.index ?? 0] ?? cards.at(-1);
    const results = workspace.current.querySelector<HTMLElement>(".generation-results");
    (target ?? results)?.focus();
  }, [awaitingRelease, detailsEntryKey, props.open, visibleDetailsItem, visibleItems]);

  useLayoutEffect(() => {
    if (!props.open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        props.onClose("escape");
        return;
      }
      if (event.key !== "Tab" || !workspace.current) return;

      const focusable = focusableElements(workspace.current);
      const first = focusable[0];
      const last = focusable.at(-1);
      if (!first || !last) return;

      const active = document.activeElement;
      if (!workspace.current.contains(active)) {
        event.preventDefault();
        (event.shiftKey ? last : first).focus();
        return;
      }
      if (!focusable.includes(active as HTMLElement)) {
        event.preventDefault();
        (event.shiftKey ? last : first).focus();
        return;
      }
      if (!event.shiftKey && active === last) {
        event.preventDefault();
        first.focus();
      } else if (event.shiftKey && active === first) {
        event.preventDefault();
        last.focus();
      }
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [props.onClose, props.open]);

  if (!props.open) return null;

  const closeDetails = () => {
    if (!detailsItem) return;
    restoreDetailsFocus.current = {
      jobId: detailsItem.jobId,
      index: detailsSource.current?.index ?? 0,
    };
    setDetailsEntryKey(undefined);
    detailsSource.current = undefined;
    detailsSnapshot.current = undefined;
  };

  return (
    <section
      ref={workspace}
      id="generation-archive"
      className="generation-workspace"
      role="dialog"
      aria-modal="true"
      aria-labelledby="generation-workspace-title"
      onFocusCapture={() => {
        focusInsideWorkspace.current = true;
      }}
      onBlurCapture={(event) => {
        const next = event.relatedTarget;
        if (next && !event.currentTarget.contains(next)) {
          focusInsideWorkspace.current = false;
        }
      }}
    >
      <header className="generation-workspace-header">
        <div>
          <p className="panel-kicker">The shared timeline</p>
          <h2 id="generation-workspace-title" ref={heading} tabIndex={-1}>
            Explore generations
          </h2>
          <p>{visibleItems.length} {visibleItems.length === 1 ? "result" : "results"}</p>
        </div>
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
      </header>
      <GenerationToolbar filters={filters} onChange={setFilters} />
      {detailsItem?.kind === "activity" ? (
        <GenerationActivityDetails
          entry={detailsItem}
          headingRef={detailsHeading}
        />
      ) : detailsItem?.kind === "release" ? (
        <GenerationDetails
          item={detailsItem.release}
          headingRef={detailsHeading}
          onView={props.onView}
        />
      ) : (
        <GenerationGrid
          items={visibleItems}
          allItemsCount={entries.length}
          status={filters.status}
          loading={props.loading}
          onSelect={(entry) => {
            detailsSource.current = {
              key: entry.key,
              jobId: entry.jobId,
              index: visibleItems.findIndex((visible) => visible.key === entry.key),
            };
            detailsSnapshot.current = entry;
            setDetailsEntryKey(entry.key);
          }}
          {...(props.previewReleaseId ? { selectedReleaseId: props.previewReleaseId } : {})}
          {...(props.error !== undefined ? { error: props.error } : {})}
        />
      )}
    </section>
  );
}
