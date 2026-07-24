import type {
  GenerationCategory,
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

export function filterGenerations(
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
