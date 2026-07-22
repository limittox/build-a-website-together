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
      <button type="button" onClick={onClose}>Back to gallery</button>
      <GenerationThumbnail item={item} large />
      <h2 id="generation-details-heading" ref={headingRef}>{item.title}</h2>
      <p>{categoryLabel(item.category)}</p>
      <time dateTime={item.publishedAt}>
        {new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" }).format(
          new Date(item.publishedAt),
        )}
      </time>
      <h3>Prompt</h3>
      <p>{item.prompt}</p>
      {item.available ? (
        <button type="button" onClick={() => onView(item)}>View generation</button>
      ) : (
        <p>
          This generation&apos;s retained files have expired, but its prompt and publication details remain available.
        </p>
      )}
    </section>
  );
}
