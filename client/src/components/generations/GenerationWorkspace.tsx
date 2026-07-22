import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { ReleaseHistoryItem } from "../../../../src/shared/contracts";
import {
  DEFAULT_GENERATION_FILTERS,
  filterGenerations,
} from "./filter-generations";
import { GenerationDetails } from "./GenerationDetails";
import { GenerationGrid } from "./GenerationGrid";
import { GenerationToolbar } from "./GenerationToolbar";

interface Props {
  open: boolean;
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
  const [detailsReleaseId, setDetailsReleaseId] = useState<string>();
  const workspace = useRef<HTMLElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const detailsHeading = useRef<HTMLHeadingElement>(null);
  const wasOpen = useRef(false);
  const restoreDetailsFocus = useRef<string | undefined>(undefined);
  const detailsSource = useRef<{
    releaseId: string;
    index: number;
  } | undefined>(undefined);
  const focusInsideWorkspace = useRef(false);
  const visibleItems = useMemo(
    () => filterGenerations(props.items, filters),
    [filters, props.items],
  );
  const detailsItem = detailsReleaseId
    ? visibleItems.find((item) => item.releaseId === detailsReleaseId)
    : undefined;

  useEffect(() => {
    if (!props.open) {
      setDetailsReleaseId(undefined);
      restoreDetailsFocus.current = undefined;
      detailsSource.current = undefined;
    }
  }, [props.open]);

  useEffect(() => {
    if (props.open && !wasOpen.current) heading.current?.focus();
    wasOpen.current = props.open;
  }, [props.open]);

  useEffect(() => {
    if (props.open && detailsItem) detailsHeading.current?.focus();
  }, [detailsItem?.releaseId, props.open]);

  useLayoutEffect(() => {
    const releaseId = restoreDetailsFocus.current;
    if (!props.open || detailsItem || !releaseId || !workspace.current) return;
    const source = Array.from(
      workspace.current.querySelectorAll<HTMLButtonElement>("button[data-release-id]"),
    ).find((button) => button.dataset.releaseId === releaseId);
    source?.focus();
    restoreDetailsFocus.current = undefined;
  }, [detailsItem, props.open]);

  useLayoutEffect(() => {
    if (!props.open || !detailsReleaseId || detailsItem || !workspace.current) return;
    const source = detailsSource.current;
    setDetailsReleaseId(undefined);
    detailsSource.current = undefined;
    if (!focusInsideWorkspace.current) return;

    const cards = Array.from(
      workspace.current.querySelectorAll<HTMLButtonElement>("button[data-release-id]"),
    );
    const target = cards[source?.index ?? 0] ?? cards.at(-1);
    const results = workspace.current.querySelector<HTMLElement>(".generation-results");
    (target ?? results)?.focus();
  }, [detailsItem, detailsReleaseId, props.open, visibleItems]);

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
        <button
          className="close-button"
          type="button"
          aria-label="Close archive"
          onClick={() => props.onClose("button")}
        >
          ×
        </button>
      </header>
      <GenerationToolbar filters={filters} onChange={setFilters} />
      {detailsItem ? (
        <GenerationDetails
          item={detailsItem}
          headingRef={detailsHeading}
          onClose={() => {
            restoreDetailsFocus.current = detailsItem.releaseId;
            setDetailsReleaseId(undefined);
          }}
          onView={props.onView}
        />
      ) : (
        <GenerationGrid
          items={visibleItems}
          allItemsCount={props.items.length}
          status={filters.status}
          loading={props.loading}
          onSelect={(item) => {
            detailsSource.current = {
              releaseId: item.releaseId,
              index: visibleItems.findIndex((visible) => visible.releaseId === item.releaseId),
            };
            setDetailsReleaseId(item.releaseId);
          }}
          {...(props.previewReleaseId ? { selectedReleaseId: props.previewReleaseId } : {})}
          {...(props.error !== undefined ? { error: props.error } : {})}
        />
      )}
    </section>
  );
}
