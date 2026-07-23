import type { RefObject } from "react";
import type { ReleaseHistoryItem } from "../../../../src/shared/contracts";
import { GenerationThumbnail } from "./GenerationThumbnail";

interface Props {
  item: ReleaseHistoryItem;
  headingRef: RefObject<HTMLHeadingElement | null>;
  onClose: () => void;
  onView: (item: ReleaseHistoryItem) => void;
}

function categoryLabel(category: ReleaseHistoryItem["category"]): string {
  return category.charAt(0).toUpperCase() + category.slice(1);
}

export function GenerationDetails({ item, headingRef, onClose, onView }: Props) {
  return (
    <section className="generation-details" aria-labelledby="generation-details-heading">
      <GenerationThumbnail item={item} large />
      <div className="generation-details-copy">
        <button type="button" onClick={onClose}>Back to gallery</button>
        <h2 id="generation-details-heading" ref={headingRef} tabIndex={-1}>{item.title}</h2>
        <p>{categoryLabel(item.category)}</p>
        <dl className="generation-details-facts">
          <div>
            <dt>Build status</dt>
            <dd>{item.status === "published" ? "Working" : "Failed"}</dd>
          </div>
          <div>
            <dt>Availability</dt>
            <dd>{item.available ? "Available" : "Expired"}</dd>
          </div>
        </dl>
        <time dateTime={item.publishedAt}>
          {new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" }).format(
            new Date(item.publishedAt),
          )}
        </time>
        <h3>Prompt</h3>
        <p className="generation-prompt">{item.prompt}</p>
        {item.available ? (
          <button className="generation-view" type="button" onClick={() => onView(item)}>
            View generation
          </button>
        ) : (
          <p>
            This generation&apos;s retained files have expired, but its prompt and publication details remain available.
          </p>
        )}
      </div>
    </section>
  );
}
