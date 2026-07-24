import type {
  GenerationCategory,
  ReleaseHistoryItem,
} from "../../../../src/shared/contracts";
import type {
  ActivityArchiveEntry,
  ArchiveEntry,
  ReleaseArchiveEntry,
} from "./archive-entries";

export type GenerationStatusFilter = "working" | "failed";
export type GenerationCategoryFilter = "all" | GenerationCategory;

export interface GenerationFilters {
  query: string;
  status: GenerationStatusFilter;
  category: GenerationCategoryFilter;
}

export const DEFAULT_GENERATION_FILTERS: GenerationFilters = {
  query: "",
  status: "working",
  category: "all",
};

function filterArchiveEntries(
  entries: ArchiveEntry[],
  filters: GenerationFilters,
): ArchiveEntry[] {
  const query = filters.query.trim().toLocaleLowerCase();
  const visible = entries.filter((entry) => {
    if (entry.kind === "activity") {
      return filters.status === "working"
        && filters.category === "all"
        && (!query || entry.job.prompt.toLocaleLowerCase().includes(query));
    }
    const release = entry.release;
    const matchesStatus = filters.status === "working"
      ? release.status === "published"
      : release.status === "published_error";
    const matchesCategory = filters.category === "all"
      || release.category === filters.category;
    const matchesQuery = !query || `${release.title}\n${release.prompt}`
      .toLocaleLowerCase().includes(query);
    return matchesStatus && matchesCategory && matchesQuery;
  });

  const activity = visible.filter(
    (entry): entry is ActivityArchiveEntry => entry.kind === "activity",
  );
  const releases = visible
    .filter((entry): entry is ReleaseArchiveEntry => entry.kind === "release")
    .toSorted((left, right) =>
      Date.parse(right.release.publishedAt) - Date.parse(left.release.publishedAt));
  return [...activity, ...releases];
}

function isArchiveEntry(
  entry: ArchiveEntry | ReleaseHistoryItem,
): entry is ArchiveEntry {
  return "kind" in entry;
}

function releaseEntry(release: ReleaseHistoryItem): ReleaseArchiveEntry {
  return {
    kind: "release",
    key: `release:${release.releaseId}`,
    jobId: release.jobId,
    release,
  };
}

export function filterGenerations(
  entries: ArchiveEntry[],
  filters: GenerationFilters,
): ArchiveEntry[];
export function filterGenerations(
  releases: ReleaseHistoryItem[],
  filters: GenerationFilters,
): ReleaseHistoryItem[];
export function filterGenerations(
  entries: ArchiveEntry[] | ReleaseHistoryItem[],
  filters: GenerationFilters,
): ArchiveEntry[] | ReleaseHistoryItem[] {
  const firstEntry = entries.at(0);
  if (!firstEntry) return [];
  if (isArchiveEntry(firstEntry)) {
    return filterArchiveEntries(entries as ArchiveEntry[], filters);
  }

  return filterArchiveEntries(
    (entries as ReleaseHistoryItem[]).map(releaseEntry),
    filters,
  ).map((entry) => {
    if (entry.kind !== "release") {
      throw new Error("Legacy release filtering cannot produce activity entries.");
    }
    return entry.release;
  });
}
