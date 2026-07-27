import { type ComponentProps } from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import type {
  PublicJob,
  ReleaseHistoryItem,
} from "../../../../src/shared/contracts";
import { GenerationWorkspace } from "./GenerationWorkspace";

function job(
  id: string,
  status: PublicJob["status"],
  overrides: Partial<PublicJob> = {},
): PublicJob {
  return {
    id,
    prompt: `Prompt for ${id}`,
    status,
    createdAt: "2026-07-24T01:05:00.000Z",
    ...overrides,
  };
}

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
    jobs: [],
    items: [oldest, failed, newest, unavailable],
    loading: false,
    onClose,
    onView,
    ...overrides,
  };
  const view = render(<GenerationWorkspace {...props} />);
  return { ...view, onClose, onView, props };
}

function entryIds(): string[] {
  return Array.from(
    document.querySelectorAll(".generation-grid [data-entry-id]"),
  ).map((element) => element.getAttribute("data-entry-id") ?? "");
}

describe("GenerationWorkspace", () => {
  it("defaults to Working and presents cards newest first", () => {
    renderWorkspace();

    expect(screen.getByRole("radio", { name: "Working" })).toBeChecked();
    expect(entryIds()).toEqual(["release:newest", "release:oldest", "release:unavailable"]);
    expect(screen.getByText("3 results")).toBeInTheDocument();
  });

  it("presents the running job and FIFO queued jobs before releases", () => {
    renderWorkspace({
      jobs: [
        job("queued-later", "queued", { createdAt: "2026-07-24T01:03:00.000Z" }),
        job("running", "running", { createdAt: "2026-07-24T01:04:00.000Z" }),
        job("queued-earlier", "queued", { createdAt: "2026-07-24T01:02:00.000Z" }),
      ],
    });

    expect(entryIds()).toEqual([
      "job:running",
      "job:queued-earlier",
      "job:queued-later",
      "release:newest",
      "release:oldest",
      "release:unavailable",
    ]);
    expect(screen.getByText("Building")).toBeInTheDocument();
    expect(screen.getByText("Queued #1")).toBeInTheDocument();
    expect(screen.getByText("Queued #2")).toBeInTheDocument();
    expect(screen.getByText("6 results")).toBeInTheDocument();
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
    expect(entryIds()).toEqual(["release:failed"]);

    await user.click(screen.getByRole("radio", { name: "Working" }));
    for (const category of ["Game", "Tool", "Art", "Website", "Experiment"]) {
      await user.click(screen.getByRole("button", { name: category }));
      expect(entryIds()).toEqual([`release:category-${category.toLocaleLowerCase()}`]);
    }
  });

  it("searches both titles and prompts", async () => {
    const user = userEvent.setup();
    renderWorkspace();
    const search = screen.getByRole("searchbox", { name: "Search generations" });

    await user.type(search, "newest");
    expect(entryIds()).toEqual(["release:newest"]);

    await user.clear(search);
    await user.type(search, "nowhere in its title");
    expect(entryIds()).toEqual(["release:oldest"]);
  });

  it("searches activity prompts and excludes activities from Failed and category filters", async () => {
    const user = userEvent.setup();
    renderWorkspace({
      jobs: [
        job("live-search", "running", {
          prompt: "Build a uniquely searchable live dashboard",
        }),
      ],
    });
    const search = screen.getByRole("searchbox", { name: "Search generations" });

    await user.type(search, "uniquely searchable");
    expect(entryIds()).toEqual(["job:live-search"]);

    await user.click(screen.getByRole("radio", { name: "Failed" }));
    expect(entryIds()).toEqual([]);

    await user.click(screen.getByRole("radio", { name: "Working" }));
    await user.click(screen.getByRole("button", { name: "Game" }));
    expect(entryIds()).toEqual([]);
  });

  it("shows activity details without a View action and restores its card focus", async () => {
    const user = userEvent.setup();
    renderWorkspace({
      jobs: [job("live-details", "running", { prompt: "Build live details" })],
    });

    const activityCard = screen.getByRole("button", { name: /Build live details Building/ });
    await user.click(activityCard);
    expect(screen.getByRole("heading", { name: "Build live details" })).toHaveFocus();
    expect(screen.getByText("Not published yet")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "View generation" })).not.toBeInTheDocument();
    expect(screen.getByRole("dialog", { name: "Explore generations" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "All generations" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Back to gallery" })).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "All generations" }));
    expect(screen.getByRole("dialog", { name: "Explore generations" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Build live details Building/ })).toHaveFocus();
    expect(screen.queryByRole("button", { name: "All generations" })).not.toBeInTheDocument();
  });

  it("keeps selected activity details open when state publishes before history responds", async () => {
    const user = userEvent.setup();
    const running = job("transition", "running", { prompt: "Build the transition" });
    const release = item("transition-release", {
      jobId: running.id,
      title: "Published transition",
      prompt: running.prompt,
      publishedAt: "2026-07-24T01:06:00.000Z",
    });
    const { props, rerender } = renderWorkspace({ jobs: [running], items: [] });

    await user.click(screen.getByRole("button", { name: /Build the transition Building/ }));
    expect(screen.getByText("Building")).toBeInTheDocument();

    const publishedJob = { ...running, status: "published" as const, releaseId: release.releaseId };
    rerender(
      <GenerationWorkspace
        {...props}
        jobs={[publishedJob]}
        items={[]}
        loading
      />,
    );

    expect(screen.getByRole("heading", { name: "Build the transition" })).toBeInTheDocument();
    expect(screen.getByText("Building")).toBeInTheDocument();
    expect(screen.queryByLabelText("Generation results")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "View generation" })).not.toBeInTheDocument();

    rerender(
      <GenerationWorkspace
        {...props}
        jobs={[publishedJob]}
        items={[release]}
        loading={false}
      />,
    );

    expect(screen.getByRole("heading", { name: "Published transition" })).toBeInTheDocument();
    expect(screen.getByText("Build status").nextElementSibling).toHaveTextContent("Working");
    expect(screen.getByRole("button", { name: "View generation" })).toBeInTheDocument();
    expect(screen.queryByLabelText("Generation results")).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "All generations" }));
    expect(entryIds()).toEqual(["release:transition-release"]);
    expect(screen.getByRole("button", { name: "Published transition" })).toHaveFocus();
  });

  it("binds selected activity details when history responds before state publishes", async () => {
    const user = userEvent.setup();
    const running = job("history-first", "running", { prompt: "Build history first" });
    const release = item("history-first-release", {
      jobId: running.id,
      title: "History-first release",
      prompt: running.prompt,
      publishedAt: "2026-07-24T01:06:00.000Z",
    });
    const { props, rerender } = renderWorkspace({ jobs: [running], items: [] });

    await user.click(screen.getByRole("button", { name: /Build history first Building/ }));
    rerender(<GenerationWorkspace {...props} jobs={[running]} items={[release]} />);

    expect(screen.getByRole("heading", { name: "History-first release" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "View generation" })).toBeInTheDocument();

    const viewAction = screen.getByRole("button", { name: "View generation" });
    viewAction.focus();
    rerender(
      <GenerationWorkspace
        {...props}
        jobs={[{ ...running, status: "published", releaseId: release.releaseId }]}
        items={[release]}
      />,
    );

    expect(screen.getByRole("heading", { name: "History-first release" })).toBeInTheDocument();
    expect(viewAction).toHaveFocus();
  });

  it("preserves a failed-publication gap with a release ID, then clears when the failed release is filtered out", async () => {
    const user = userEvent.setup();
    const running = job("failed-handoff", "running", { prompt: "Build then fail" });
    const fallback = item("failed-handoff-fallback", {
      title: "Working fallback",
      publishedAt: "2026-07-24T01:04:00.000Z",
    });
    const failedRelease = item("failed-handoff-release", {
      jobId: running.id,
      title: "Failed handoff release",
      prompt: running.prompt,
      status: "published_error",
      thumbnailState: "failed",
      publishedAt: "2026-07-24T01:06:00.000Z",
    });
    const failedJob = {
      ...running,
      status: "published_error" as const,
      releaseId: failedRelease.releaseId,
    };
    const { props, rerender } = renderWorkspace({
      jobs: [running],
      items: [fallback],
    });

    await user.click(screen.getByRole("button", { name: /Build then fail Building/ }));
    rerender(
      <GenerationWorkspace
        {...props}
        jobs={[failedJob]}
        items={[fallback]}
        loading
      />,
    );

    expect(screen.getByRole("heading", { name: "Build then fail" })).toBeInTheDocument();
    expect(screen.getByText("Build status").nextElementSibling).toHaveTextContent("Building");

    rerender(
      <GenerationWorkspace
        {...props}
        jobs={[failedJob]}
        items={[failedRelease, fallback]}
        loading={false}
      />,
    );

    expect(screen.queryByRole("heading", { name: "Build then fail" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Working fallback" })).toHaveFocus();
    await user.click(screen.getByRole("radio", { name: "Failed" }));
    expect(entryIds()).toEqual(["release:failed-handoff-release"]);
  });

  it("recovers immediately when a failed publication has no release ID", async () => {
    const user = userEvent.setup();
    const running = job("failed-no-release", "running", {
      prompt: "Fail without a release",
    });
    const fallback = item("failed-no-release-fallback", {
      title: "Failure fallback",
    });
    const { props, rerender } = renderWorkspace({
      jobs: [running],
      items: [fallback],
    });

    await user.click(screen.getByRole("button", { name: /Fail without a release Building/ }));
    rerender(
      <GenerationWorkspace
        {...props}
        jobs={[{ ...running, status: "published_error" }]}
        items={[fallback]}
        loading
      />,
    );

    expect(screen.queryByRole("heading", { name: "Fail without a release" }))
      .not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Failure fallback" })).toHaveFocus();
  });

  it("recovers when history finishes without the promised release", async () => {
    const user = userEvent.setup();
    const running = job("missing-release", "running", {
      prompt: "Publish a missing release",
    });
    const fallback = item("missing-release-fallback", {
      title: "Missing release fallback",
    });
    const published = {
      ...running,
      status: "published" as const,
      releaseId: "missing-from-history",
    };
    const { props, rerender } = renderWorkspace({
      jobs: [running],
      items: [fallback],
    });

    await user.click(screen.getByRole("button", { name: /Publish a missing release Building/ }));
    rerender(
      <GenerationWorkspace
        {...props}
        jobs={[published]}
        items={[fallback]}
        loading
      />,
    );
    expect(screen.getByRole("heading", { name: "Publish a missing release" }))
      .toBeInTheDocument();

    rerender(
      <GenerationWorkspace
        {...props}
        jobs={[published]}
        items={[fallback]}
        loading={false}
      />,
    );

    expect(screen.queryByRole("heading", { name: "Publish a missing release" }))
      .not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Missing release fallback" })).toHaveFocus();
  });

  it("clears a successful publication gap when status or category filters exclude it", async () => {
    const user = userEvent.setup();
    const statusJob = job("status-filter-gap", "running", { prompt: "Status filter gap" });
    const failedFallback = item("status-failed-fallback", {
      title: "Failed fallback",
      status: "published_error",
      thumbnailState: "failed",
    });
    const statusRelease = item("status-filter-release", {
      jobId: statusJob.id,
      title: "Status-filtered release",
      prompt: statusJob.prompt,
    });
    const statusPublished = {
      ...statusJob,
      status: "published" as const,
      releaseId: statusRelease.releaseId,
    };
    const first = renderWorkspace({
      jobs: [statusJob],
      items: [failedFallback],
    });

    await user.click(screen.getByRole("button", { name: /Status filter gap Building/ }));
    first.rerender(
      <GenerationWorkspace
        {...first.props}
        jobs={[statusPublished]}
        items={[failedFallback]}
        loading
      />,
    );
    await user.click(screen.getByRole("radio", { name: "Failed" }));

    expect(screen.getByRole("button", { name: /Failed fallback Failed/ })).toHaveFocus();
    first.rerender(
      <GenerationWorkspace
        {...first.props}
        jobs={[statusPublished]}
        items={[statusRelease, failedFallback]}
      />,
    );
    expect(screen.queryByRole("heading", { name: "Status-filtered release" }))
      .not.toBeInTheDocument();
    expect(entryIds()).toEqual(["release:status-failed-fallback"]);
    first.unmount();

    const categoryJob = job("category-filter-gap", "running", {
      prompt: "Category filter gap",
    });
    const gameFallback = item("category-game-fallback", {
      title: "Game fallback",
      category: "game",
    });
    const categoryRelease = item("category-filter-release", {
      jobId: categoryJob.id,
      title: "Category-filtered release",
      prompt: categoryJob.prompt,
      category: "tool",
    });
    const categoryPublished = {
      ...categoryJob,
      status: "published" as const,
      releaseId: categoryRelease.releaseId,
    };
    const second = renderWorkspace({
      jobs: [categoryJob],
      items: [gameFallback],
    });

    await user.click(screen.getByRole("button", { name: /Category filter gap Building/ }));
    second.rerender(
      <GenerationWorkspace
        {...second.props}
        jobs={[categoryPublished]}
        items={[gameFallback]}
        loading
      />,
    );
    await user.click(screen.getByRole("button", { name: "Game" }));

    expect(screen.getByRole("button", { name: "Game fallback" })).toHaveFocus();
    second.rerender(
      <GenerationWorkspace
        {...second.props}
        jobs={[categoryPublished]}
        items={[categoryRelease, gameFallback]}
      />,
    );
    expect(screen.queryByRole("heading", { name: "Category-filtered release" }))
      .not.toBeInTheDocument();
    expect(entryIds()).toEqual(["release:category-game-fallback"]);
  });

  it("restores nearest-card or results focus when details close during a publication gap", async () => {
    const user = userEvent.setup();
    const running = job("gap-close", "running", { prompt: "Close the gap" });
    const fallback = item("gap-close-fallback", { title: "Gap close fallback" });
    const published = { ...running, status: "published" as const, releaseId: "pending" };
    const first = renderWorkspace({ jobs: [running], items: [fallback] });

    await user.click(screen.getByRole("button", { name: /Close the gap Building/ }));
    first.rerender(
      <GenerationWorkspace
        {...first.props}
        jobs={[published]}
        items={[fallback]}
        loading
      />,
    );
    await user.click(screen.getByRole("button", { name: "All generations" }));
    expect(screen.getByRole("button", { name: "Gap close fallback" })).toHaveFocus();
    first.unmount();

    const second = renderWorkspace({ jobs: [running], items: [] });
    await user.click(screen.getByRole("button", { name: /Close the gap Building/ }));
    second.rerender(
      <GenerationWorkspace
        {...second.props}
        jobs={[published]}
        items={[]}
        loading
      />,
    );
    await user.click(screen.getByRole("button", { name: "All generations" }));
    expect(screen.getByLabelText("Generation results")).toHaveFocus();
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

  it("uses one header action to return published details to the unchanged filtered grid", async () => {
    const user = userEvent.setup();
    const { onView } = renderWorkspace();
    const search = screen.getByRole("searchbox", { name: "Search generations" });

    expect(screen.queryByRole("button", { name: "All generations" })).not.toBeInTheDocument();
    await user.type(search, "oldest");
    expect(entryIds()).toEqual(["release:oldest"]);

    const card = screen.getByRole("button", { name: "Oldest working" });
    await user.click(card);

    expect(screen.getAllByRole("button", { name: "All generations" })).toHaveLength(1);
    expect(screen.queryByRole("button", { name: "Back to gallery" })).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "All generations" }));

    expect(screen.getByRole("dialog", { name: "Explore generations" })).toBeInTheDocument();
    expect(entryIds()).toEqual(["release:oldest"]);
    expect(screen.getByRole("button", { name: "Oldest working" })).toHaveFocus();
    expect(onView).not.toHaveBeenCalled();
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

    const cards = document.querySelectorAll<HTMLButtonElement>(".generation-grid [data-entry-id]");
    cards[cards.length - 1]?.focus();
    const tabEvent = new KeyboardEvent("keydown", { bubbles: true, cancelable: true, key: "Tab" });
    cards[cards.length - 1]!.dispatchEvent(tabEvent);
    expect(tabEvent.defaultPrevented).toBe(true);
    expect(screen.getByRole("button", { name: "Close archive" })).toHaveFocus();
    fireEvent.keyDown(screen.getByRole("button", { name: "Close archive" }), { key: "Tab", shiftKey: true });
    expect(cards[cards.length - 1]).toHaveFocus();

    await user.click(screen.getByRole("button", { name: "Oldest working" }));
    expect(screen.getByRole("heading", { name: "Oldest working" })).toHaveFocus();
    await user.click(screen.getByRole("button", { name: "All generations" }));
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

  it("recovers the nearest card when queued details disappear without a release", async () => {
    const user = userEvent.setup();
    const first = job("queue-first", "queued", { createdAt: "2026-07-24T01:01:00.000Z" });
    const selected = job("queue-selected", "queued", { createdAt: "2026-07-24T01:02:00.000Z" });
    const last = job("queue-last", "queued", { createdAt: "2026-07-24T01:03:00.000Z" });
    const { props, rerender } = renderWorkspace({
      jobs: [first, selected, last],
      items: [],
    });

    await user.click(screen.getByRole("button", { name: /Prompt for queue-selected Queued #2/ }));
    rerender(<GenerationWorkspace {...props} jobs={[first, last]} items={[]} />);

    expect(screen.getByRole("button", { name: /Prompt for queue-last Queued #2/ })).toHaveFocus();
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
    const back = screen.getByRole("button", { name: "All generations" });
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

  it("does not steal focus when queue refreshes clone activity state", async () => {
    const user = userEvent.setup();
    const running = job("clone-running", "running", { prompt: "Clone-safe activity" });
    const queued = job("clone-queued", "queued");
    const { props, rerender } = renderWorkspace({
      jobs: [running, queued],
      items: [newest],
    });
    const cloneJobs = () => [running, queued].map((entry) => ({ ...entry }));

    const search = screen.getByRole("searchbox", { name: "Search generations" });
    search.focus();
    rerender(<GenerationWorkspace {...props} jobs={cloneJobs()} items={[newest]} />);
    expect(search).toHaveFocus();

    const working = screen.getByRole("radio", { name: "Working" });
    working.focus();
    rerender(<GenerationWorkspace {...props} jobs={cloneJobs()} items={[newest]} />);
    expect(working).toHaveFocus();

    const card = screen.getByRole("button", { name: /Clone-safe activity Building/ });
    card.focus();
    rerender(<GenerationWorkspace {...props} jobs={cloneJobs()} items={[newest]} />);
    expect(screen.getByRole("button", { name: /Clone-safe activity Building/ })).toHaveFocus();

    await user.click(screen.getByRole("button", { name: /Clone-safe activity Building/ }));
    const back = screen.getByRole("button", { name: "All generations" });
    back.focus();
    rerender(<GenerationWorkspace {...props} jobs={cloneJobs()} items={[newest]} />);
    expect(back).toHaveFocus();
  });

  it("keeps stale cards visible and announces a refresh error", () => {
    renderWorkspace({ error: "The archive refresh failed." });

    expect(entryIds()).toEqual(["release:newest", "release:oldest", "release:unavailable"]);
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
