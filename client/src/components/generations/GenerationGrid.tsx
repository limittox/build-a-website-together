import { useLayoutEffect, useRef } from "react";
import type { ArchiveEntry } from "./archive-entries";
import type { GenerationStatusFilter } from "./filter-generations";
import { GenerationActivityCard } from "./GenerationActivityCard";
import { GenerationCard } from "./GenerationCard";

interface Props {
  items: ArchiveEntry[];
  allItemsCount: number;
  status: GenerationStatusFilter;
  selectedReleaseId?: string;
  loading: boolean;
  error?: string;
  onSelect: (item: ArchiveEntry) => void;
}

function emptyMessage({ loading, allItemsCount, status }: Pick<Props, "loading" | "allItemsCount" | "status">): string {
  if (loading && allItemsCount === 0) return "Loading generations…";
  if (allItemsCount === 0 && status === "working") return "No working generations yet.";
  if (allItemsCount === 0) return "No failed generations yet.";
  return "No generations match these filters.";
}

export function GenerationGrid({
  items,
  allItemsCount,
  status,
  selectedReleaseId,
  loading,
  error,
  onSelect,
}: Props) {
  const results = useRef<HTMLDivElement>(null);
  const focusedCard = useRef<{ key: string; index: number } | undefined>(undefined);

  useLayoutEffect(() => {
    const previous = focusedCard.current;
    const container = results.current;
    if (!previous || !container) return;

    const cards = Array.from(
      container.querySelectorAll<HTMLButtonElement>("button[data-entry-id]"),
    );
    const same = cards.find((card) => card.dataset.entryId === previous.key);
    const activeElement = document.activeElement;
    if (
      (activeElement === document.body && same)
      || (activeElement && activeElement !== document.body && !container.contains(activeElement))
    ) {
      focusedCard.current = undefined;
      return;
    }
    if (same) {
      same.focus();
      return;
    }

    const nearest = cards[previous.index] ?? cards.at(-1);
    (nearest ?? container).focus();
    if (!nearest) focusedCard.current = undefined;
  }, [items]);

  return (
    <div
      ref={results}
      className="generation-results"
      aria-label="Generation results"
      tabIndex={-1}
      onBlur={(event) => {
        const next = event.relatedTarget;
        if (next && !event.currentTarget.contains(next)) {
          focusedCard.current = undefined;
        }
      }}
    >
      {items.length > 0 ? (
        <div
          className="generation-grid"
        >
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
        </div>
      ) : (
        <p className="generation-empty" role="status">
          {emptyMessage({ loading, allItemsCount, status })}
        </p>
      )}
      {error ? <p className="generation-error" role="status">{error}</p> : null}
    </div>
  );
}
