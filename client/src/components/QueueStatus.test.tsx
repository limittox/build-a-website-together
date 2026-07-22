import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { PublicJob } from "../../../src/shared/contracts";
import type { ConnectionState } from "../hooks/useQueueEvents";
import { QueueStatus, queuePresentation } from "./QueueStatus";

function job(status: PublicJob["status"], prompt = "Make it collaborative"): PublicJob {
  return {
    id: `${status}-${prompt}`,
    prompt,
    status,
    createdAt: "2026-07-22T00:00:00.000Z",
  };
}

describe.each<{
  name: string;
  jobs: PublicJob[];
  connection: ConnectionState;
  label: string;
  dot: "offline" | "building" | "ready";
  activity: string;
}>([
  {
    name: "Connecting",
    jobs: [],
    connection: "connecting",
    label: "Connecting",
    dot: "offline",
    activity: "Loading the shared queue.",
  },
  {
    name: "Reconnecting",
    jobs: [],
    connection: "reconnecting",
    label: "Reconnecting",
    dot: "offline",
    activity: "Waiting for the shared queue.",
  },
  {
    name: "Ready",
    jobs: [],
    connection: "connected",
    label: "Ready",
    dot: "ready",
    activity: "Say what should happen next.",
  },
  {
    name: "queued count",
    jobs: [job("queued"), job("queued", "Add a garden")],
    connection: "connected",
    label: "2 queued",
    dot: "building",
    activity: "The next change is about to begin.",
  },
  {
    name: "Building copy",
    jobs: [job("running", "Paint the whole site blue"), job("queued")],
    connection: "connected",
    label: "Building · 1 queued",
    dot: "building",
    activity: "Now building: Paint the whole site blue",
  },
])("QueueStatus: $name", ({ jobs, connection, label, dot, activity }) => {
  it("renders the queue label and status dot", () => {
    render(<QueueStatus jobs={jobs} connection={connection} />);

    expect(screen.getByText(label)).toBeInTheDocument();
    expect(document.querySelector("#status-dot")).toHaveAttribute("data-state", dot);
    expect(queuePresentation(jobs, connection).activity).toBe(activity);
  });
});

describe("queuePresentation", () => {
  it("shortens a long running prompt", () => {
    const prompt = "x".repeat(80);
    expect(queuePresentation([job("running", prompt)], "connected").activity)
      .toBe(`Now building: ${"x".repeat(73)}…`);
  });

  it("never reports Ready before state succeeds or after a state failure", () => {
    expect(queuePresentation([], "connected", "loading")).toMatchObject({
      label: "Loading queue",
      dot: "offline",
    });
    expect(queuePresentation([], "connected", "error")).toMatchObject({
      label: "Queue unavailable",
      dot: "offline",
    });
  });
});
