import { act, renderHook, waitFor } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { ReleaseHistoryItem } from "../../../src/shared/contracts";
import { usePreviewSelection } from "./usePreviewSelection";

function item(
  releaseId: string,
  overrides: Partial<ReleaseHistoryItem> = {},
): ReleaseHistoryItem {
  return {
    jobId: `job-${releaseId}`,
    releaseId,
    prompt: `Generation ${releaseId}`,
    title: `Generation ${releaseId}`,
    category: "experiment",
    status: "published",
    publishedAt: "2026-07-22T01:00:00.000Z",
    available: true,
    current: false,
    thumbnailState: overrides.thumbnailState ?? (overrides.available === false
      ? "unavailable"
      : "pending"),
    ...overrides,
  };
}

describe("usePreviewSelection", () => {
  it("refreshes selected metadata by release ID without clearing or switching it", async () => {
    const selected = item("release-old", { prompt: "Original prompt" });
    const other = item("release-other");
    const { result, rerender } = renderHook(
      ({ items }) => usePreviewSelection(items),
      { initialProps: { items: [selected, other] } },
    );

    act(() => result.current.select(selected));
    expect(result.current.selected).toEqual(selected);

    const expired = { ...selected, prompt: "Refreshed prompt", available: false };
    rerender({ items: [other, expired] });

    await waitFor(() => expect(result.current.selected).toEqual(expired));
    expect(result.current.selected?.releaseId).toBe("release-old");

    act(() => result.current.clear());
    expect(result.current.selected).toBeUndefined();
  });

  it("ignores unavailable selections and retains selection when the item is absent", () => {
    const available = item("release-old");
    const unavailable = item("release-expired", { available: false });
    const { result, rerender } = renderHook(
      ({ items }) => usePreviewSelection(items),
      { initialProps: { items: [available, unavailable] } },
    );

    act(() => result.current.select(unavailable));
    expect(result.current.selected).toBeUndefined();
    act(() => result.current.select(available));
    rerender({ items: [] });

    expect(result.current.selected?.releaseId).toBe("release-old");
  });
});
