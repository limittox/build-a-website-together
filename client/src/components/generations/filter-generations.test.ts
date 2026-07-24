import { describe, expect, it } from "vitest";
import type {
  PublicJob,
  ReleaseHistoryItem,
} from "../../../../src/shared/contracts";
import { composeArchiveEntries } from "./archive-entries";
import {
  DEFAULT_GENERATION_FILTERS,
  filterGenerations,
} from "./filter-generations";

function item(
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

function job(id: string, overrides: Partial<PublicJob> = {}): PublicJob {
  return {
    id,
    prompt: "A generation in progress",
    status: "queued",
    createdAt: "2026-07-22T01:05:00.000Z",
    ...overrides,
  };
}

describe("filterGenerations", () => {
  const working = item("working", {
    title: "Ocean atlas",
    prompt: "An illustrated sea chart",
    category: "art",
    publishedAt: "2026-07-20T01:05:00.000Z",
  });
  const failed = item("failed", {
    title: "Puzzle planner",
    prompt: "Build a sudoku tool",
    category: "tool",
    status: "published_error",
    publishedAt: "2026-07-22T01:05:00.000Z",
  });
  const newest = item("newest", {
    title: "Newest site",
    prompt: "A tiny site",
    category: "website",
    publishedAt: "2026-07-23T01:05:00.000Z",
  });
  const running = job("running", { status: "running" });
  const queued = job("queued", { prompt: "Queued-only phrase" });

  function entries(releases: ReleaseHistoryItem[]) {
    return composeArchiveEntries([running, queued], releases);
  }

  it("uses default filters to exclude published errors", () => {
    expect(filterGenerations(composeArchiveEntries([], [working, failed]), DEFAULT_GENERATION_FILTERS)
      .map((entry) => entry.key)).toEqual(["release:working"]);
  });

  it("uses the Failed filter to exclude working items", () => {
    expect(filterGenerations(composeArchiveEntries([], [working, failed]), {
      ...DEFAULT_GENERATION_FILTERS,
      status: "failed",
    }).map((entry) => entry.key)).toEqual(["release:failed"]);
  });

  it("matches title and prompt-only text case-insensitively", () => {
    expect(filterGenerations(composeArchiveEntries([], [working, failed]), {
      ...DEFAULT_GENERATION_FILTERS,
      query: "OCEAN",
    }).map((entry) => entry.key)).toEqual(["release:working"]);
    expect(filterGenerations(composeArchiveEntries([], [working, failed]), {
      ...DEFAULT_GENERATION_FILTERS,
      query: "SUDOKU",
      status: "failed",
    }).map((entry) => entry.key)).toEqual(["release:failed"]);
  });

  it("combines category, status, and query filters with AND", () => {
    expect(filterGenerations(composeArchiveEntries([], [working, failed, newest]), {
      query: "planner",
      status: "failed",
      category: "tool",
    }).map((entry) => entry.key)).toEqual(["release:failed"]);
    expect(filterGenerations(composeArchiveEntries([], [working, failed, newest]), {
      query: "planner",
      status: "working",
      category: "tool",
    })).toEqual([]);
  });

  it("leaves its input unmodified and returns results newest first", () => {
    const source = entries([working, newest]);
    const sourceKeys = source.map((entry) => entry.key);

    expect(filterGenerations(source, DEFAULT_GENERATION_FILTERS).map((entry) => entry.key))
      .toEqual(["job:running", "job:queued", "release:newest", "release:working"]);
    expect(source.map((entry) => entry.key)).toEqual(sourceKeys);
  });

  it("keeps callers that provide raw release arrays compatible", () => {
    const releases = [working, newest];
    const emptyReleases: ReleaseHistoryItem[] = [];

    expect(filterGenerations(releases, DEFAULT_GENERATION_FILTERS)
      .map((release) => release.releaseId)).toEqual(["newest", "working"]);
    expect(releases).toEqual([working, newest]);
    expect(filterGenerations(emptyReleases, DEFAULT_GENERATION_FILTERS)).toEqual([]);
  });

  it("shows activities only for the working, all-category view", () => {
    const source = entries([working, failed, newest]);

    expect(filterGenerations(source, {
      ...DEFAULT_GENERATION_FILTERS,
      status: "failed",
    }).every((entry) => entry.kind === "release")).toBe(true);
    expect(filterGenerations(source, {
      ...DEFAULT_GENERATION_FILTERS,
      category: "website",
    }).some((entry) => entry.kind === "activity")).toBe(false);
    expect(filterGenerations(source, {
      ...DEFAULT_GENERATION_FILTERS,
      query: "queued-only phrase",
    }).map((entry) => entry.key)).toEqual(["job:queued"]);
  });
});
