import { useEffect, useRef } from "react";
import type { ReleaseHistoryItem } from "../../../src/shared/contracts";

function description(item: ReleaseHistoryItem): string {
  const time = new Intl.DateTimeFormat(undefined, {
    hour: "numeric",
    minute: "2-digit",
  }).format(new Date(item.publishedAt));
  const prompt = item.prompt.length > 90
    ? `${item.prompt.slice(0, 89)}…`
    : item.prompt;
  return `${time} · ${prompt}`;
}

export function PreviewBanner(props: {
  item: ReleaseHistoryItem;
  focusRequest: number;
  onBackToLive: () => void;
}) {
  const button = useRef<HTMLButtonElement>(null);
  useEffect(() => button.current?.focus(), [props.focusRequest]);

  return (
    <section className="preview-banner" aria-live="polite">
      <div>
        <strong>Viewing an older generation</strong>
        <span>{description(props.item)}</span>
      </div>
      <button ref={button} type="button" onClick={props.onBackToLive}>
        Back to live
      </button>
    </section>
  );
}
