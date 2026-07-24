import type {
  GenerationCategory,
  ReleaseHistoryItem,
} from "../../../../src/shared/contracts";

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
  items: ReleaseHistoryItem[],
  filters: GenerationFilters,
): ReleaseHistoryItem[] {
  const query = filters.query.trim().toLocaleLowerCase();
  return items
    .filter((item) => filters.status === "working"
      ? item.status === "published"
      : item.status === "published_error")
    .filter((item) => filters.category === "all" || item.category === filters.category)
    .filter((item) => !query || `${item.title}\n${item.prompt}`
      .toLocaleLowerCase().includes(query))
    .toSorted((left, right) =>
      Date.parse(right.publishedAt) - Date.parse(left.publishedAt));
}
