import type { ReleaseHistoryItem } from "../../../src/shared/contracts";

interface Props {
  item: ReleaseHistoryItem;
  selected: boolean;
  onSelect: (item: ReleaseHistoryItem) => void;
  onFocus: () => void;
}

function formatTime(value: string): string {
  return new Intl.DateTimeFormat(undefined, {
    hour: "numeric",
    minute: "2-digit",
  }).format(new Date(value));
}

export function GenerationRow({ item, selected, onSelect, onFocus }: Props) {
  const status = !item.available
    ? "Expired"
    : item.current
      ? "Live"
      : item.status === "published_error"
        ? "Published error"
        : "Published";
  const marker = !item.available ? "expired" : item.current ? "live" : item.status;
  const className = [
    "history-item",
    !item.available && "is-expired",
    item.current && "is-current",
    selected && "is-selected",
  ].filter(Boolean).join(" ");
  const content = (
    <>
      <span className="history-marker" data-status={marker} aria-hidden="true" />
      <div>
        <p className="history-prompt">{item.prompt}</p>
        <div className="history-meta">
          <span>{status}</span>
          <time className="history-time" dateTime={item.publishedAt}>
            {formatTime(item.publishedAt)}
          </time>
          {item.available ? <span className="history-action">View</span> : null}
        </div>
      </div>
    </>
  );

  if (!item.available) {
    return (
      <article className={className} data-release-id={item.releaseId}>
        {content}
      </article>
    );
  }
  return (
    <button
      type="button"
      className={className}
      data-release-id={item.releaseId}
      aria-pressed={selected}
      onClick={() => onSelect(item)}
      onFocus={onFocus}
    >
      {content}
    </button>
  );
}
