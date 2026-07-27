import { createRef } from "react";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import type { ReleaseHistoryItem } from "../../../../src/shared/contracts";
import { GenerationDetails } from "./GenerationDetails";

function item(overrides: Partial<ReleaseHistoryItem> = {}): ReleaseHistoryItem {
  return {
    jobId: "job-release-1",
    releaseId: "release-1",
    prompt: "Build a large, colourful maze explorer with keyboard controls.",
    title: "Maze explorer",
    category: "game",
    status: "published",
    publishedAt: "2026-07-22T01:05:00.000Z",
    available: true,
    current: false,
    thumbnailState: "pending",
    ...overrides,
  };
}

function renderDetails(itemToRender = item()) {
  const onView = vi.fn();
  const headingRef = createRef<HTMLHeadingElement>();
  render(
    <GenerationDetails
      item={itemToRender}
      headingRef={headingRef}
      onView={onView}
    />,
  );
  return { onView, headingRef };
}

describe("GenerationDetails", () => {
  it("renders the full prompt as text", () => {
    renderDetails();

    expect(screen.getByText("Build a large, colourful maze explorer with keyboard controls."))
      .toBeInTheDocument();
    expect(screen.getByText("Working")).toBeInTheDocument();
    expect(screen.getByText("Available")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Back to gallery" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "All generations" })).not.toBeInTheDocument();
  });

  it("does not offer the View action for unavailable releases", () => {
    renderDetails(item({ available: false, thumbnailState: "unavailable" }));

    expect(screen.queryByRole("button", { name: "View generation" })).not.toBeInTheDocument();
    expect(screen.getByText(
      "This generation's retained files have expired, but its prompt and publication details remain available.",
    )).toBeInTheDocument();
    expect(screen.getByText("Expired")).toBeInTheDocument();
  });

  it("renders failed build status explicitly", () => {
    renderDetails(item({ status: "published_error" }));

    expect(screen.getByText("Failed")).toBeInTheDocument();
  });

  it("emits the exact item once when View is clicked without navigating", async () => {
    const user = userEvent.setup();
    const release = item();
    const { onView } = renderDetails(release);
    const view = screen.getByRole("button", { name: "View generation" });

    await user.click(view);

    expect(onView).toHaveBeenCalledExactlyOnceWith(release);
    expect(view).not.toHaveAttribute("href");
  });
});
