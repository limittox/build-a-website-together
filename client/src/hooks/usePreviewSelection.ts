import { useEffect, useState } from "react";
import type { ReleaseHistoryItem } from "../../../src/shared/contracts";

export function usePreviewSelection(items: ReleaseHistoryItem[]) {
  const [selected, setSelected] = useState<ReleaseHistoryItem>();

  useEffect(() => {
    if (!selected) return;
    const refreshed = items.find((item) => item.releaseId === selected.releaseId);
    if (refreshed) setSelected(refreshed);
  }, [items, selected?.releaseId]);

  return {
    selected,
    select: (item: ReleaseHistoryItem) => {
      if (item.available) setSelected(item);
    },
    clear: () => setSelected(undefined),
  };
}
