import type { ReleaseHistoryItem } from "../../../../src/shared/contracts";
import { GenerationThumbnail } from "./GenerationThumbnail";

interface Props {
  item: ReleaseHistoryItem;
  entryKey?: string;
  selected: boolean;
  onSelect: (item: ReleaseHistoryItem) => void;
  onFocus: () => void;
}

function categoryLabel(category: ReleaseHistoryItem["category"]): string {
  return category.charAt(0).toUpperCase() + category.slice(1);
}

function statusLabel(item: ReleaseHistoryItem): "Current" | "Failed" | "Unavailable" | undefined {
  if (!item.available) return "Unavailable";
  if (item.current) return "Current";
  if (item.status === "published_error") return "Failed";
  return undefined;
}

export function GenerationCard({ item, entryKey, selected, onSelect, onFocus }: Props) {
  const status = statusLabel(item);
  const accessibleName = status ? `${item.title} ${status}` : item.title;

  return (
    <button
      type="button"
      className={`generation-card${selected ? " is-selected" : ""}`}
      data-release-id={item.releaseId}
      data-entry-id={entryKey ?? `release:${item.releaseId}`}
      data-entry-kind="release"
      data-job-id={item.jobId}
      aria-pressed={selected}
      aria-label={accessibleName}
      onClick={() => onSelect(item)}
      onFocus={onFocus}
    >
      <GenerationThumbnail item={item} />
      <span className="generation-card-copy">
        <span className="generation-card-title">{item.title}</span>
        <span className="generation-card-meta">
          <span>{categoryLabel(item.category)}</span>
          <time dateTime={item.publishedAt}>
            {new Intl.DateTimeFormat(undefined, { dateStyle: "medium" }).format(
              new Date(item.publishedAt),
            )}
          </time>
        </span>
        {selected || status ? (
          <span className="generation-badges">
            {selected ? <span className="generation-badge" data-kind="current">Viewing</span> : null}
            {status ? (
              <span
                className="generation-badge"
                data-kind={status === "Current" ? "current" : status.toLocaleLowerCase()}
              >
                {status}
              </span>
            ) : null}
          </span>
        ) : null}
      </span>
    </button>
  );
}
