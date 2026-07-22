import { GENERATION_CATEGORIES } from "../../../../src/shared/contracts";
import type { GenerationCategory } from "../../../../src/shared/contracts";
import type { GenerationFilters, GenerationStatusFilter } from "./filter-generations";

interface Props {
  filters: GenerationFilters;
  onChange: (filters: GenerationFilters) => void;
}

function categoryLabel(category: GenerationCategory): string {
  return category.charAt(0).toUpperCase() + category.slice(1);
}

export function GenerationToolbar({ filters, onChange }: Props) {
  const setStatus = (status: GenerationStatusFilter) => {
    onChange({ ...filters, status });
  };
  const setCategory = (category: GenerationFilters["category"]) => {
    onChange({ ...filters, category });
  };

  return (
    <div className="generation-toolbar">
      <label className="generation-search">
        Search generations
        <input
          type="search"
          value={filters.query}
          onChange={(event) => onChange({ ...filters, query: event.target.value })}
        />
      </label>
      <fieldset className="generation-filter-group">
        <legend>Generation status</legend>
        <label className="generation-filter">
          <input
            type="radio"
            name="generation-status"
            checked={filters.status === "working"}
            onChange={() => setStatus("working")}
          />
          Working
        </label>
        <label className="generation-filter">
          <input
            type="radio"
            name="generation-status"
            checked={filters.status === "failed"}
            onChange={() => setStatus("failed")}
          />
          Failed
        </label>
      </fieldset>
      <div className="generation-filter-group" aria-label="Generation category">
        <button
          className="generation-filter"
          type="button"
          aria-pressed={filters.category === "all"}
          onClick={() => setCategory("all")}
        >
          All
        </button>
        {GENERATION_CATEGORIES.map((category) => (
          <button
            key={category}
            className="generation-filter"
            type="button"
            aria-pressed={filters.category === category}
            onClick={() => setCategory(category)}
          >
            {categoryLabel(category)}
          </button>
        ))}
      </div>
    </div>
  );
}
