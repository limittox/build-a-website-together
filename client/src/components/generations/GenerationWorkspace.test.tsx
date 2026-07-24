import { type ComponentProps } from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import type { ReleaseHistoryItem } from "../../../../src/shared/contracts";
import { GenerationWorkspace } from "./GenerationWorkspace";

function item(
  releaseId: string,
  overrides: Partial<ReleaseHistoryItem> = {},
): ReleaseHistoryItem {
  return {
    jobId: `job-${releaseId}`,
    releaseId,
    prompt: `Prompt for ${releaseId}`,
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

const newest = item("newest", {
  title: "Newest working",
  category: "game",
  publishedAt: "2026-07-23T01:05:00.000Z",
});
const oldest = item("oldest", {
  title: "Oldest working",
  category: "tool",
  prompt: "A prompt phrase that appears nowhere in its title.",
});
const failed = item("failed", {
  title: "Failed website",
  category: "website",
  status: "published_error",
  thumbnailState: "failed",
});
const unavailable = item("unavailable", {
  title: "Expired art",
  category: "art",
  available: false,
  thumbnailState: "unavailable",
});

function renderWorkspace(
  overrides: Partial<ComponentProps<typeof GenerationWorkspace>> = {},
) {
  const onClose = vi.fn();
  const onView = vi.fn();
  const props: ComponentProps<typeof GenerationWorkspace> = {
    open: true,
    items: [oldest, failed, newest, unavailable],
    loading: false,
    onClose,
    onView,
    ...overrides,
  };
  const view = render(<GenerationWorkspace {...props} />);
  return { ...view, onClose, onView, props };
}

function releaseIds(): string[] {
  const grid = document.querySelector(".generation-grid");
  if (!grid) return [];
  return Array.from(grid.querySelectorAll("[data-release-id]"))
    .map((element) => element.getAttribute("data-release-id") ?? "");
}

describe("GenerationWorkspace", () => {
  it("defaults to Working and presents cards newest first", () => {
    renderWorkspace();

    expect(screen.getByRole("radio", { name: "Working" })).toBeChecked();
    expect(releaseIds()).toEqual(["newest", "oldest", "unavailable"]);
    expect(screen.getByText("3 results")).toBeInTheDocument();
  });

  it("filters failed generations and supports every category control", async () => {
    const user = userEvent.setup();
    renderWorkspace({
      items: [
        ...["game", "tool", "art", "website", "experiment"].map((category, index) => item(
          `category-${category}`,
          { category: category as ReleaseHistoryItem["category"], publishedAt: `2026-07-2${index}T01:05:00.000Z` },
        )),
        failed,
      ],
    });

    await user.click(screen.getByRole("radio", { name: "Failed" }));
    expect(releaseIds()).toEqual(["failed"]);

    await user.click(screen.getByRole("radio", { name: "Working" }));
    for (const category of ["Game", "Tool", "Art", "Website", "Experiment"]) {
      await user.click(screen.getByRole("button", { name: category }));
      expect(releaseIds()).toEqual([`category-${category.toLocaleLowerCase()}`]);
    }
  });

  it("searches both titles and prompts", async () => {
    const user = userEvent.setup();
    renderWorkspace();
    const search = screen.getByRole("searchbox", { name: "Search generations" });

    await user.type(search, "newest");
    expect(releaseIds()).toEqual(["newest"]);

    await user.clear(search);
    await user.type(search, "nowhere in its title");
    expect(releaseIds()).toEqual(["oldest"]);
  });

  it("opens details without changing the preview, then views the exact item once", async () => {
    const user = userEvent.setup();
    const { onView } = renderWorkspace();

    await user.click(screen.getByRole("button", { name: "Oldest working" }));
    expect(screen.getByRole("heading", { name: "Oldest working" })).toHaveFocus();
    expect(onView).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: "View generation" }));
    expect(onView).toHaveBeenCalledExactlyOnceWith(oldest);
  });

  it("omits View for unavailable generation details", async () => {
    const user = userEvent.setup();
    renderWorkspace();

    await user.click(screen.getByRole("button", { name: /Expired art Unavailable/ }));
    expect(screen.queryByRole("button", { name: "View generation" })).not.toBeInTheDocument();
    expect(screen.getByText(/retained files have expired/i)).toBeInTheDocument();
  });

  it("keeps filters while closed and clears details when their card is filtered out", async () => {
    const user = userEvent.setup();
    const { props, rerender } = renderWorkspace();
    const search = screen.getByRole("searchbox", { name: "Search generations" });

    await user.type(search, "oldest");
    rerender(<GenerationWorkspace {...props} open={false} />);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    rerender(<GenerationWorkspace {...props} open />);
    expect(screen.getByRole("searchbox", { name: "Search generations" })).toHaveValue("oldest");

    await user.click(screen.getByRole("button", { name: "Oldest working" }));
    const restoredSearch = screen.getByRole("searchbox", { name: "Search generations" });
    await user.clear(restoredSearch);
    await user.type(restoredSearch, "not a matching generation");
    expect(screen.queryByRole("heading", { name: "Oldest working" })).not.toBeInTheDocument();
    expect(screen.getByText("No generations match these filters.")).toBeInTheDocument();
  });

  it("focuses the workspace, traps Tab, supports Escape, and restores card focus from details", async () => {
    const user = userEvent.setup();
    const { onClose } = renderWorkspace();
    const title = screen.getByRole("heading", { name: "Explore generations" });
    expect(title).toHaveFocus();

    fireEvent.keyDown(document, { key: "Escape" });
    expect(onClose).toHaveBeenCalledWith("escape");
    onClose.mockClear();

    const cards = document.querySelectorAll<HTMLButtonElement>(".generation-grid [data-release-id]");
    cards[cards.length - 1]?.focus();
    const tabEvent = new KeyboardEvent("keydown", { bubbles: true, cancelable: true, key: "Tab" });
    cards[cards.length - 1]!.dispatchEvent(tabEvent);
    expect(tabEvent.defaultPrevented).toBe(true);
    expect(screen.getByRole("button", { name: "Close archive" })).toHaveFocus();
    fireEvent.keyDown(screen.getByRole("button", { name: "Close archive" }), { key: "Tab", shiftKey: true });
    expect(cards[cards.length - 1]).toHaveFocus();

    await user.click(screen.getByRole("button", { name: "Oldest working" }));
    expect(screen.getByRole("heading", { name: "Oldest working" })).toHaveFocus();
    await user.click(screen.getByRole("button", { name: "Back to gallery" }));
    expect(screen.getByRole("button", { name: "Oldest working" })).toHaveFocus();

    await user.keyboard("{Escape}");
    expect(onClose).toHaveBeenCalledExactlyOnceWith("escape");
  });

  it("refocuses the same card after refresh and the nearest card when it disappears", () => {
    const before = item("before", { publishedAt: "2026-07-24T01:05:00.000Z" });
    const focused = item("focused", { publishedAt: "2026-07-23T01:05:00.000Z" });
    const after = item("after", { publishedAt: "2026-07-22T01:05:00.000Z" });
    const { props, rerender } = renderWorkspace({ items: [before, focused, after] });
    const focusedCard = screen.getByRole("button", { name: "Generation focused" });
    focusedCard.focus();

    rerender(<GenerationWorkspace {...props} items={[{ ...focused }, before, after]} />);
    expect(screen.getByRole("button", { name: "Generation focused" })).toHaveFocus();

    rerender(<GenerationWorkspace {...props} items={[before, after]} />);
    expect(screen.getByRole("button", { name: "Generation after" })).toHaveFocus();
  });

  it("recovers focus when selected details disappear after refresh", async () => {
    const user = userEvent.setup();
    const before = item("before", { publishedAt: "2026-07-24T01:05:00.000Z" });
    const focused = item("focused", { publishedAt: "2026-07-23T01:05:00.000Z" });
    const after = item("after", { publishedAt: "2026-07-22T01:05:00.000Z" });
    const { props, rerender } = renderWorkspace({ items: [before, focused, after] });

    await user.click(screen.getByRole("button", { name: "Generation focused" }));
    expect(screen.getByRole("heading", { name: "Generation focused" })).toHaveFocus();
    rerender(<GenerationWorkspace {...props} items={[before, after]} />);

    expect(screen.getByRole("button", { name: "Generation after" })).toHaveFocus();
  });

  it("focuses the results empty state when selected details or the focused last card disappear", async () => {
    const user = userEvent.setup();
    const only = item("only");
    const first = renderWorkspace({ items: [only] });
    await user.click(screen.getByRole("button", { name: "Generation only" }));

    first.rerender(<GenerationWorkspace {...first.props} items={[]} />);
    const detailsEmptyResults = screen.getByLabelText("Generation results");
    expect(detailsEmptyResults).toHaveFocus();
    fireEvent.keyDown(detailsEmptyResults, { key: "Tab" });
    expect(screen.getByRole("button", { name: "Close archive" })).toHaveFocus();
    first.unmount();

    const second = renderWorkspace({ items: [only] });
    screen.getByRole("button", { name: "Generation only" }).focus();
    second.rerender(<GenerationWorkspace {...second.props} items={[]} />);
    const cardEmptyResults = screen.getByLabelText("Generation results");
    expect(cardEmptyResults).toHaveFocus();
    fireEvent.keyDown(cardEmptyResults, { key: "Tab", shiftKey: true });
    expect(screen.getByRole("button", { name: "Experiment" })).toHaveFocus();
  });

  it("does not recover disappearing details focus after focus intentionally leaves the modal", async () => {
    const user = userEvent.setup();
    const only = item("only");
    const { props, rerender } = renderWorkspace({ items: [only] });
    const external = document.createElement("button");
    external.textContent = "External destination";
    document.body.append(external);
    await user.click(screen.getByRole("button", { name: "Generation only" }));
    external.focus();

    rerender(<GenerationWorkspace {...props} items={[]} />);

    expect(external).toHaveFocus();
    external.remove();
  });

  it("does not reclaim focus after it deliberately leaves the grid", () => {
    const { props, rerender } = renderWorkspace();
    const external = document.createElement("button");
    external.textContent = "External control";
    document.body.append(external);
    screen.getByRole("button", { name: "Oldest working" }).focus();
    external.focus();

    rerender(<GenerationWorkspace {...props} items={[newest, unavailable]} />);
    expect(external).toHaveFocus();
    external.remove();
  });

  it("does not reclaim focus after a body or null-related-target blur", () => {
    const { props, rerender } = renderWorkspace();
    const oldestCard = screen.getByRole("button", { name: "Oldest working" });
    oldestCard.focus();
    oldestCard.blur();
    expect(document.body).toHaveFocus();

    rerender(
      <GenerationWorkspace
        {...props}
        items={props.items.map((release) => ({ ...release }))}
      />,
    );

    expect(document.body).toHaveFocus();
  });

  it("does not steal details action focus when a refresh clones the selected release", async () => {
    const user = userEvent.setup();
    const { props, rerender } = renderWorkspace();
    await user.click(screen.getByRole("button", { name: "Oldest working" }));
    const back = screen.getByRole("button", { name: "Back to gallery" });
    back.focus();

    rerender(
      <GenerationWorkspace
        {...props}
        items={props.items.map((release) => ({ ...release }))}
      />,
    );
    expect(back).toHaveFocus();

    const view = screen.getByRole("button", { name: "View generation" });
    view.focus();
    rerender(
      <GenerationWorkspace
        {...props}
        items={props.items.map((release) => ({ ...release }))}
      />,
    );
    expect(view).toHaveFocus();
  });

  it("keeps stale cards visible and announces a refresh error", () => {
    renderWorkspace({ error: "The archive refresh failed." });

    expect(releaseIds()).toEqual(["newest", "oldest", "unavailable"]);
    expect(screen.getByText("The archive refresh failed.")).toHaveAttribute("role", "status");
  });

  it("uses the loading, no-working, no-failed, and no-match empty states", async () => {
    const user = userEvent.setup();
    const { props, rerender } = renderWorkspace({ items: [], loading: true });
    expect(screen.getByText("Loading generations…")).toBeInTheDocument();

    rerender(<GenerationWorkspace {...props} items={[]} loading={false} />);
    expect(screen.getByText("No working generations yet.")).toBeInTheDocument();

    await user.click(screen.getByRole("radio", { name: "Failed" }));
    expect(screen.getByText("No failed generations yet.")).toBeInTheDocument();

    rerender(<GenerationWorkspace {...props} items={[newest]} loading={false} />);
    await user.click(screen.getByRole("radio", { name: "Working" }));
    await user.type(screen.getByRole("searchbox", { name: "Search generations" }), "missing");
    expect(screen.getByText("No generations match these filters.")).toBeInTheDocument();
  });
});
