import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { ReleaseHistoryItem } from "../../../src/shared/contracts";
import { PreviewBanner } from "./PreviewBanner";

function item(prompt: string): ReleaseHistoryItem {
  return {
    jobId: "job-old",
    releaseId: "release-old",
    prompt,
    status: "published",
    publishedAt: "2026-07-22T01:05:00.000Z",
    available: true,
    current: false,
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
      <PreviewBanner item={item(prompt)} onBackToLive={vi.fn()} />,
    );
    const description = container.querySelector<HTMLSpanElement>(".preview-banner span");
    const displayedPrompt = description?.textContent?.split(" · ")[1];

    expect(description).toHaveTextContent(expectedTime);
    expect(displayedPrompt).toBe(`${"x".repeat(89)}…`);
    expect(displayedPrompt).toHaveLength(90);
    expect(description).not.toHaveTextContent(prompt);
    expect(screen.getByRole("button", { name: "Back to live" })).toHaveFocus();
  });
});
