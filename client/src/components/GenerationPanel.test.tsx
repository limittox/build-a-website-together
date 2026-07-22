import { createRef, type ComponentProps } from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import type { ReleaseHistoryItem } from "../../../src/shared/contracts";
import { GenerationPanel } from "./GenerationPanel";

function item(
  releaseId: string,
  prompt: string,
  overrides: Partial<ReleaseHistoryItem> = {},
): ReleaseHistoryItem {
  return {
    jobId: `job-${releaseId}`,
    releaseId,
    prompt,
    title: prompt,
    category: "experiment",
    status: "published",
    publishedAt: "2026-07-22T01:05:00.000Z",
    available: true,
    current: false,
    thumbnailState: overrides.thumbnailState ?? (overrides.available === false
      ? "unavailable"
      : "pending"),
    ...overrides,
  };
}

const current = item("release-live", "Current generation", {
  status: "published_error",
  current: true,
});
const old = item("release-old", "Old generation");
const expired = item("release-expired", "Expired generation", {
  status: "published_error",
  available: false,
  current: true,
});

function renderPanel(overrides: Partial<ComponentProps<typeof GenerationPanel>> = {}) {
  const closeButtonRef = createRef<HTMLButtonElement>();
  const onClose = vi.fn();
  const onSelect = vi.fn();
  const props: ComponentProps<typeof GenerationPanel> = {
    open: true,
    items: [current, old, expired],
    loading: false,
    closeButtonRef,
    onClose,
    onSelect,
    ...overrides,
  };
  const view = render(<GenerationPanel {...props} />);
  return { ...view, closeButtonRef, onClose, onSelect, props };
}

describe("GenerationPanel", () => {
  it("renders live, published, selected, error, and expired row semantics with status precedence", () => {
    renderPanel({ selectedReleaseId: "release-live" });

    expect(screen.getByText("Expired")).toBeInTheDocument();
    expect(screen.getByText("Live")).toBeInTheDocument();
    expect(screen.getByText("Published")).toBeInTheDocument();
    expect(screen.queryByText("Published error")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Old generation/ }))
      .toHaveAttribute("aria-pressed", "false");
    expect(screen.getByRole("button", { name: /Current generation/ }))
      .toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("button", { name: /Current generation/ }))
      .toHaveClass("is-current", "is-selected");
    expect(screen.getByText("Expired generation").closest("article"))
      .toHaveClass("is-expired", "is-current");
    expect(screen.getAllByText("View")).toHaveLength(2);
  });

  it("shows published-error status when no higher-precedence state applies", () => {
    renderPanel({
      items: [item("release-error", "Failed generation", { status: "published_error" })],
    });

    expect(screen.getByText("Published error")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Failed generation/ })
      .querySelector("[data-status='published_error']")).toBeInTheDocument();
  });

  it("focuses the close button when the panel opens", () => {
    const { closeButtonRef } = renderPanel();

    expect(closeButtonRef.current).toHaveFocus();
  });

  it("focuses the existing close button on a closed-to-open transition", () => {
    const closeButtonRef = createRef<HTMLButtonElement>();
    const props: ComponentProps<typeof GenerationPanel> = {
      open: false,
      items: [],
      loading: false,
      closeButtonRef,
      onClose: vi.fn(),
      onSelect: vi.fn(),
    };
    const { rerender } = render(<GenerationPanel {...props} />);

    rerender(<GenerationPanel {...props} open />);

    expect(closeButtonRef.current).toHaveFocus();
  });

  it("reports Escape and close-button reasons independently", async () => {
    const user = userEvent.setup();
    const { onClose } = renderPanel();

    await user.keyboard("{Escape}");
    expect(onClose).toHaveBeenCalledWith("escape");
    await user.click(screen.getByRole("button", { name: "Close history" }));
    expect(onClose).toHaveBeenLastCalledWith("button");
  });

  it("selects available rows and leaves expired rows non-interactive", async () => {
    const user = userEvent.setup();
    const { onSelect } = renderPanel();

    await user.click(screen.getByRole("button", { name: /Old generation/ }));
    expect(onSelect).toHaveBeenCalledWith(old);
    expect(screen.queryByRole("button", { name: /Expired generation/ }))
      .not.toBeInTheDocument();
    await user.click(screen.getByText("Expired generation"));
    expect(onSelect).toHaveBeenCalledOnce();
  });

  it("moves focus to the next available DOM row when the focused release expires", () => {
    const before = item("release-before", "Before generation");
    const focused = item("release-focused", "Focused generation");
    const next = item("release-next", "Next generation");
    const closeButtonRef = createRef<HTMLButtonElement>();
    const props: ComponentProps<typeof GenerationPanel> = {
      open: true,
      items: [before, focused, next],
      loading: false,
      closeButtonRef,
      onClose: vi.fn(),
      onSelect: vi.fn(),
    };
    const { rerender } = render(<GenerationPanel {...props} />);
    screen.getByRole("button", { name: /Focused generation/ }).focus();

    rerender(
      <GenerationPanel
        {...props}
        items={[before, { ...focused, available: false }, next]}
      />,
    );

    expect(screen.getByRole("button", { name: /Next generation/ })).toHaveFocus();
  });

  it("moves focus to the previous available row when there is no next row", () => {
    const previous = item("release-previous", "Previous generation");
    const focused = item("release-focused", "Focused generation");
    const closeButtonRef = createRef<HTMLButtonElement>();
    const props: ComponentProps<typeof GenerationPanel> = {
      open: true,
      items: [previous, focused],
      loading: false,
      closeButtonRef,
      onClose: vi.fn(),
      onSelect: vi.fn(),
    };
    const { rerender } = render(<GenerationPanel {...props} />);
    screen.getByRole("button", { name: /Focused generation/ }).focus();

    rerender(
      <GenerationPanel
        {...props}
        items={[previous, { ...focused, available: false }]}
      />,
    );

    expect(screen.getByRole("button", { name: /Previous generation/ })).toHaveFocus();
  });

  it("moves focus to Close when no selectable row remains", () => {
    const focused = item("release-focused", "Focused generation");
    const closeButtonRef = createRef<HTMLButtonElement>();
    const props: ComponentProps<typeof GenerationPanel> = {
      open: true,
      items: [focused],
      loading: false,
      closeButtonRef,
      onClose: vi.fn(),
      onSelect: vi.fn(),
    };
    const { rerender } = render(<GenerationPanel {...props} />);
    screen.getByRole("button", { name: /Focused generation/ }).focus();

    rerender(
      <GenerationPanel {...props} items={[{ ...focused, available: false }]} />,
    );

    expect(closeButtonRef.current).toHaveFocus();
  });

  it("removes the Escape listener when the panel closes or unmounts", () => {
    const onClose = vi.fn();
    const { rerender, unmount, props } = renderPanel({ onClose });
    onClose.mockClear();

    rerender(<GenerationPanel {...props} open={false} />);
    fireEvent.keyDown(document, { key: "Escape" });
    expect(onClose).not.toHaveBeenCalled();

    unmount();
    fireEvent.keyDown(document, { key: "Escape" });
    expect(onClose).not.toHaveBeenCalled();
  });

  it("does not reclaim focus after focus deliberately leaves the history list", () => {
    const closeButtonRef = createRef<HTMLButtonElement>();
    const props: ComponentProps<typeof GenerationPanel> = {
      open: true,
      items: [current, old],
      loading: false,
      closeButtonRef,
      onClose: vi.fn(),
      onSelect: vi.fn(),
    };
    const { rerender } = render(
      <>
        <button type="button">External control</button>
        <GenerationPanel {...props} />
      </>,
    );
    screen.getByRole("button", { name: /Old generation/ }).focus();
    const external = screen.getByRole("button", { name: "External control" });
    external.focus();

    rerender(
      <>
        <button type="button">External control</button>
        <GenerationPanel {...props} items={[{ ...current }, { ...old }]} />
      </>,
    );

    expect(external).toHaveFocus();
  });

  it("does not reclaim a still-available row after it is deliberately blurred", () => {
    const closeButtonRef = createRef<HTMLButtonElement>();
    const props: ComponentProps<typeof GenerationPanel> = {
      open: true,
      items: [current, old],
      loading: false,
      closeButtonRef,
      onClose: vi.fn(),
      onSelect: vi.fn(),
    };
    const { rerender } = render(<GenerationPanel {...props} />);
    const oldRow = screen.getByRole("button", { name: /Old generation/ });
    oldRow.focus();
    oldRow.blur();
    expect(document.body).toHaveFocus();

    rerender(
      <GenerationPanel {...props} items={[{ ...current }, { ...old }]} />,
    );

    expect(document.body).toHaveFocus();
    expect(screen.getByRole("button", { name: /Old generation/ })).not.toHaveFocus();
  });

  it("keeps unchanged release rows mounted by stable release ID when order changes", () => {
    const closeButtonRef = createRef<HTMLButtonElement>();
    const props: ComponentProps<typeof GenerationPanel> = {
      open: true,
      items: [current, old],
      loading: false,
      closeButtonRef,
      onClose: vi.fn(),
      onSelect: vi.fn(),
    };
    const { rerender } = render(<GenerationPanel {...props} />);
    const oldNode = screen.getByRole("button", { name: /Old generation/ });

    rerender(<GenerationPanel {...props} items={[old, current]} />);

    expect(screen.getByRole("button", { name: /Old generation/ })).toBe(oldNode);
  });

  it("shows loading, empty, and retained-data error copy", () => {
    const { rerender, props } = renderPanel({ items: [], loading: true });
    expect(screen.getByText("Loading generations…")).toBeInTheDocument();

    rerender(<GenerationPanel {...props} items={[]} loading={false} />);
    expect(screen.getByText("Published generations will appear here.")).toBeInTheDocument();

    rerender(
      <GenerationPanel
        {...props}
        items={[old]}
        loading={false}
        error="History is temporarily unavailable."
      />,
    );
    expect(screen.getByText("History is temporarily unavailable.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Old generation/ })).toBeInTheDocument();
  });
});
