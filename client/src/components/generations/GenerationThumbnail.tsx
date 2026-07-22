import { useEffect, useState } from "react";
import type { ReleaseHistoryItem } from "../../../../src/shared/contracts";

interface Props {
  item: ReleaseHistoryItem;
  large?: boolean;
}

const thumbnailLabels = {
  pending: "Capturing preview",
  failed: "Preview unavailable",
  unavailable: "Generation expired",
} as const;

export function GenerationThumbnail({ item, large = false }: Props) {
  const [loadFailed, setLoadFailed] = useState(false);

  useEffect(() => {
    setLoadFailed(false);
  }, [item.thumbnailUrl]);

  const className = `generation-thumbnail${large ? " generation-thumbnail-large" : ""}`;
  if (item.thumbnailState === "ready" && item.thumbnailUrl && !loadFailed) {
    return (
      <div className={className}>
        <img
          src={item.thumbnailUrl}
          alt=""
          onError={() => setLoadFailed(true)}
        />
      </div>
    );
  }

  const label = item.thumbnailState === "ready"
    ? "Preview unavailable"
    : thumbnailLabels[item.thumbnailState];
  return <div className={className}>{label}</div>;
}
