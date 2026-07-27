import { createRef } from "react";
import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { PublicJob } from "../../../../src/shared/contracts";
import type { ActivityArchiveEntry } from "./archive-entries";
import { GenerationActivityDetails } from "./GenerationActivityDetails";

function entry(
  phase: ActivityArchiveEntry["phase"],
  prompt = `Full ${phase} prompt.`,
): ActivityArchiveEntry {
  const job: PublicJob = {
    id: `${phase}-job`,
    prompt,
    status: phase === "building" ? "running" : "queued",
    createdAt: "2026-07-22T01:05:00.000Z",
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

function renderDetails(entryToRender: ActivityArchiveEntry) {
  render(
    <GenerationActivityDetails
      entry={entryToRender}
      headingRef={createRef<HTMLHeadingElement>()}
    />,
  );
}

function submittedTime(createdAt: string): string {
  return new Intl.DateTimeFormat(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
  }).format(new Date(createdAt));
}

describe("GenerationActivityDetails", () => {
  it("renders building details without a queue position", () => {
    const building = entry("building");
    renderDetails(building);

    expect(screen.getByText("Building")).toBeInTheDocument();
    expect(screen.queryByText("Queue position")).not.toBeInTheDocument();
    expect(screen.getByText("Not published yet")).toBeInTheDocument();
    expect(document.querySelector(".generation-prompt")).toHaveTextContent(building.job.prompt);
    expect(screen.getByText(submittedTime(building.job.createdAt))).toBeInTheDocument();
  });

  it("renders queued details with its queue position", () => {
    const queued = entry("queued");
    renderDetails(queued);

    expect(screen.getByText("Queued")).toBeInTheDocument();
    expect(screen.getByText("Queue position")).toBeInTheDocument();
    expect(screen.getByText("#2")).toBeInTheDocument();
    expect(screen.getByText("Not published yet")).toBeInTheDocument();
    expect(document.querySelector(".generation-prompt")).toHaveTextContent(queued.job.prompt);
    expect(screen.getByText(submittedTime(queued.job.createdAt))).toBeInTheDocument();
  });

  it("does not own preview or gallery navigation actions", () => {
    renderDetails(entry("building"));

    expect(screen.queryByRole("button", { name: "View generation" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Back to gallery" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "All generations" })).not.toBeInTheDocument();
  });
});
