import { archiveEntryTitle, type ActivityArchiveEntry } from "./archive-entries";
import { GenerationActivityThumbnail } from "./GenerationActivityThumbnail";

export interface ActivityCardProps {
  entry: ActivityArchiveEntry;
  onSelect: (entry: ActivityArchiveEntry) => void;
  onFocus: () => void;
}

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
