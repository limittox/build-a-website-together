import { describe, expect, it } from "vitest";
import type {
  PublicJob,
  ReleaseHistoryItem,
} from "../../../../src/shared/contracts";
import { composeArchiveEntries } from "./archive-entries";

function job(id: string, overrides: Partial<PublicJob> = {}): PublicJob {
  return {
    id,
    prompt: "Build a generation",
    status: "queued",
    createdAt: "2026-07-22T01:05:00.000Z",
    ...overrides,
  };
}

function release(
  releaseId: string,
  overrides: Partial<ReleaseHistoryItem> = {},
): ReleaseHistoryItem {
  return {
    jobId: `job-${releaseId}`,
    releaseId,
    prompt: "A prompt",
    title: "A generation",
    category: "experiment",
    status: "published",
    publishedAt: "2026-07-22T01:05:00.000Z",
    available: true,
    current: false,
    thumbnailState: "pending",
    ...overrides,
  };
}

describe("composeArchiveEntries", () => {
  it("places live jobs ahead of releases, assigning stable queue positions", () => {
    const jobs = [
      job("queued-b"),
      job("published-job", { status: "published" }),
      job("running", { status: "running", createdAt: "2026-07-21T01:05:00.000Z" }),
      job("queued-a"),
    ];
    const releases = [
      release("release-new", { jobId: "published-job" }),
    ];

    const entries = composeArchiveEntries(jobs, releases);
    const activityEntries = entries.filter((entry) => entry.kind === "activity");

    expect(entries.map((entry) => entry.key)).toEqual([
      "job:running",
      "job:queued-a",
      "job:queued-b",
      "release:release-new",
    ]);
    expect(activityEntries.map((entry) =>
      entry.kind === "activity" ? entry.queuePosition : undefined,
    )).toEqual([undefined, 1, 2]);
    expect(entries.filter((entry) => entry.jobId === "published-job"))
      .toHaveLength(1);
  });
});
