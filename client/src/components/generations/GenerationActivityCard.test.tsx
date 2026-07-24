import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import type { PublicJob } from "../../../../src/shared/contracts";
import type { ActivityArchiveEntry } from "./archive-entries";
import { GenerationActivityCard } from "./GenerationActivityCard";

function entry(
  phase: ActivityArchiveEntry["phase"],
  overrides: Partial<PublicJob> = {},
): ActivityArchiveEntry {
  const job: PublicJob = {
    id: `${phase}-job`,
    prompt: "Build a live activity card.",
    status: phase === "building" ? "running" : "queued",
    createdAt: "2026-07-22T01:05:00.000Z",
    ...overrides,
  };

  return {
    kind: "activity",
    key: `job:${job.id}`,
    jobId: job.id,
    job,
    phase,
    ...(phase === "queued" ? { queuePosition: 2 } : {}),
  };
}

describe("GenerationActivityCard", () => {
  it("renders activity status in visible and accessible card text", () => {
    render(
      <>
        <GenerationActivityCard entry={entry("building")} onSelect={vi.fn()} onFocus={vi.fn()} />
        <GenerationActivityCard entry={entry("queued")} onSelect={vi.fn()} onFocus={vi.fn()} />
      </>,
    );

    expect(screen.getByText("Building")).toBeVisible();
    expect(screen.getByText("Queued #2")).toBeVisible();
    expect(screen.getByRole("button", { name: /Build a live activity card\. Building/ }))
      .toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Build a live activity card\. Queued #2/ }))
      .toBeInTheDocument();
  });

  it("exposes activity identity and calls selection and focus callbacks once", async () => {
    const user = userEvent.setup();
    const queued = entry("queued");
    const onSelect = vi.fn();
    const onFocus = vi.fn();
    render(<GenerationActivityCard entry={queued} onSelect={onSelect} onFocus={onFocus} />);

    const card = screen.getByRole("button", { name: /Queued #2/ });
    expect(card).toHaveAttribute("data-entry-kind", "activity");
    expect(card).toHaveAttribute("data-entry-id", "job:queued-job");
    expect(card).toHaveAttribute("data-job-id", "queued-job");

    await user.click(card);

    expect(onSelect).toHaveBeenCalledExactlyOnceWith(queued);
    expect(onFocus).toHaveBeenCalledOnce();
  });

  it("truncates an 81-code-point prompt to 79 code points plus an ellipsis", () => {
    const prompt = "x".repeat(81);
    render(<GenerationActivityCard entry={entry("building", { prompt })} onSelect={vi.fn()} onFocus={vi.fn()} />);

    expect(screen.getByText(`${"x".repeat(79)}…`)).toBeInTheDocument();
  });
});
