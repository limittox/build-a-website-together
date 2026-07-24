import type { RefObject } from "react";
import { archiveEntryTitle, type ActivityArchiveEntry } from "./archive-entries";
import { GenerationActivityThumbnail } from "./GenerationActivityThumbnail";

export interface ActivityDetailsProps {
  entry: ActivityArchiveEntry;
  headingRef: RefObject<HTMLHeadingElement | null>;
  onClose: () => void;
}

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
