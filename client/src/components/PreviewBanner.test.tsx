import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { ReleaseHistoryItem } from "../../../src/shared/contracts";
import { PreviewBanner } from "./PreviewBanner";

function item(prompt: string): ReleaseHistoryItem {
  return {
    jobId: "job-old",
    releaseId: "release-old",
    prompt,
    title: prompt,
    category: "experiment",
    status: "published",
    publishedAt: "2026-07-22T01:05:00.000Z",
    available: true,
    current: false,
    thumbnailState: "pending",
  };
}

describe("PreviewBanner", () => {
  it("shows localized time and shortens long prompts to 90 display characters", () => {
    const prompt = "x".repeat(100);
    const expectedTime = new Intl.DateTimeFormat(undefined, {
      hour: "numeric",
      minute: "2-digit",
    }).format(new Date("2026-07-22T01:05:00.000Z"));
    const { container } = render(
      <PreviewBanner item={item(prompt)} focusRequest={1} onBackToLive={vi.fn()} />,
    );
    const description = container.querySelector<HTMLSpanElement>(".preview-banner span");
    const displayedPrompt = description?.textContent?.split(" · ")[1];

    expect(description).toHaveTextContent(expectedTime);
    expect(displayedPrompt).toBe(`${"x".repeat(89)}…`);
    expect(displayedPrompt).toHaveLength(90);
    expect(description).not.toHaveTextContent(prompt);
    expect(screen.getByRole("button", { name: "Back to live" })).toHaveFocus();
  });

  it("focuses only for deliberate selection requests, not metadata refreshes", () => {
    const initial = item("Old prompt");
    const refreshed = { ...initial, prompt: "Refreshed prompt metadata" };
    const { rerender } = render(
      <>
        <button type="button">Outside control</button>
        <PreviewBanner item={initial} focusRequest={1} onBackToLive={vi.fn()} />
      </>,
    );
    const outside = screen.getByRole("button", { name: "Outside control" });
    const back = screen.getByRole("button", { name: "Back to live" });
    expect(back).toHaveFocus();
    outside.focus();

    rerender(
      <>
        <button type="button">Outside control</button>
        <PreviewBanner item={refreshed} focusRequest={1} onBackToLive={vi.fn()} />
      </>,
    );
    expect(outside).toHaveFocus();

    rerender(
      <>
        <button type="button">Outside control</button>
        <PreviewBanner item={refreshed} focusRequest={2} onBackToLive={vi.fn()} />
      </>,
    );
    expect(back).toHaveFocus();
  });
});
