import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import type { ReleaseHistoryItem } from "../../../../src/shared/contracts";
import { GenerationCard } from "./GenerationCard";

function item(
  releaseId: string,
  overrides: Partial<ReleaseHistoryItem> = {},
): ReleaseHistoryItem {
  return {
    jobId: `job-${releaseId}`,
    releaseId,
    prompt: "A complete prompt that must not be shown on the card.",
    title: `Generation ${releaseId}`,
    category: "experiment",
    status: "published",
    publishedAt: "2026-07-22T01:05:00.000Z",
    available: true,
    current: false,
    thumbnailState: "pending",
    ...overrides,
  };
}

function renderCard(itemToRender: ReleaseHistoryItem) {
  const onSelect = vi.fn();
  const onFocus = vi.fn();
  render(
    <GenerationCard
      item={itemToRender}
      selected={false}
      onSelect={onSelect}
      onFocus={onFocus}
    />,
  );
  return { onSelect, onFocus };
}

describe("GenerationCard", () => {
  it("distinguishes preview states from a failed generation badge", () => {
    const failed = item("failed", {
      status: "published_error",
      thumbnailState: "failed",
    });
    render(
      <>
        <GenerationCard item={item("pending")} selected={false} onSelect={vi.fn()} onFocus={vi.fn()} />
        <GenerationCard item={failed} selected={false} onSelect={vi.fn()} onFocus={vi.fn()} />
        <GenerationCard
          item={item("expired", {
            title: "Archived release",
            available: false,
            thumbnailState: "unavailable",
          })}
          selected={false}
          onSelect={vi.fn()}
          onFocus={vi.fn()}
        />
      </>,
    );

    expect(screen.getByText("Capturing preview")).toBeInTheDocument();
    expect(screen.getByText("Preview unavailable")).toBeInTheDocument();
    expect(screen.getByText("Generation expired")).toBeInTheDocument();
    expect(screen.getByText("Failed")).toBeInTheDocument();
  });

  it("keeps expired cards interactive so their details can open", async () => {
    const user = userEvent.setup();
    const expired = item("expired", { available: false, thumbnailState: "unavailable" });
    const { onSelect } = renderCard(expired);

    await user.click(screen.getByRole("button", { name: /Generation expired Unavailable/ }));

    expect(onSelect).toHaveBeenCalledExactlyOnceWith(expired);
  });

  it("includes applicable status in the accessible name", () => {
    renderCard(item("current", { current: true }));

    expect(screen.getByRole("button", { name: /Generation current Current/ }))
      .toBeInTheDocument();
  });

  it("exposes stable release identity without changing preview semantics", () => {
    const release = item("identity");
    const { container } = render(
      <GenerationCard
        item={release}
        entryKey="release:archive-identity"
        selected={false}
        onSelect={vi.fn()}
        onFocus={vi.fn()}
      />,
    );

    expect(screen.getByText("Capturing preview")).toBeInTheDocument();
    expect(container.querySelector(".generation-card")).toHaveAttribute("data-release-id", "identity");
    expect(container.querySelector(".generation-card")).toHaveAttribute("data-entry-id", "release:archive-identity");
    expect(container.querySelector(".generation-card")).toHaveAttribute("data-entry-kind", "release");
    expect(container.querySelector(".generation-card")).toHaveAttribute("data-job-id", "job-identity");
  });

  it("renders a textual Viewing marker for a pinned generation", () => {
    render(
      <GenerationCard
        item={item("pinned")}
        selected
        onSelect={vi.fn()}
        onFocus={vi.fn()}
      />,
    );

    expect(screen.getByText("Viewing")).toBeVisible();
    expect(screen.getByRole("button", { name: "Generation pinned" }))
      .toHaveAttribute("aria-pressed", "true");
  });
});
