import { describe, expect, it } from "vitest";
import type { ReleaseHistoryItem } from "../../../../src/shared/contracts";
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

  it("uses default filters to exclude published errors", () => {
    expect(filterGenerations([working, failed], DEFAULT_GENERATION_FILTERS))
      .toEqual([working]);
  });

  it("uses the Failed filter to exclude working items", () => {
    expect(filterGenerations([working, failed], {
      ...DEFAULT_GENERATION_FILTERS,
      status: "failed",
    })).toEqual([failed]);
  });

  it("matches title and prompt-only text case-insensitively", () => {
    expect(filterGenerations([working, failed], {
      ...DEFAULT_GENERATION_FILTERS,
      query: "OCEAN",
    })).toEqual([working]);
    expect(filterGenerations([working, failed], {
      ...DEFAULT_GENERATION_FILTERS,
      query: "SUDOKU",
      status: "failed",
    })).toEqual([failed]);
  });

  it("combines category, status, and query filters with AND", () => {
    expect(filterGenerations([working, failed, newest], {
      query: "planner",
      status: "failed",
      category: "tool",
    })).toEqual([failed]);
    expect(filterGenerations([working, failed, newest], {
      query: "planner",
      status: "working",
      category: "tool",
    })).toEqual([]);
  });

  it("leaves its input unmodified and returns results newest first", () => {
    const items = [working, newest];

    expect(filterGenerations(items, DEFAULT_GENERATION_FILTERS))
      .toEqual([newest, working]);
    expect(items).toEqual([working, newest]);
  });
});
