import {
  GENERATION_CATEGORIES,
  type GenerationCategory,
  type GenerationMetadata,
} from "../shared/contracts.js";

const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f-\u009f]/gu;
const categories = new Set<string>(GENERATION_CATEGORIES);

function truncate(value: string, maximum: number): string {
  const points = Array.from(value);
  if (points.length <= maximum) return value;
  return `${points.slice(0, maximum - 1).join("").trimEnd()}…`;
}

function clean(value: string): string {
  return value.replace(CONTROL_CHARACTERS, " ").replace(/\s+/gu, " ").trim();
}

export function fallbackGenerationTitle(prompt: string): string {
  const words = clean(prompt).split(/\s+/u).filter(Boolean).slice(0, 6);
  return words.length > 0 ? truncate(words.join(" "), 60) : "Untitled generation";
}

export function normalizeGenerationMetadata(
  prompt: string,
  candidate?: { title?: unknown; category?: unknown },
): GenerationMetadata {
  const proposedTitle = typeof candidate?.title === "string"
    ? clean(candidate.title)
    : "";
  const title = proposedTitle && Array.from(proposedTitle).length <= 80
    ? proposedTitle
    : fallbackGenerationTitle(prompt);
  const proposedCategory = typeof candidate?.category === "string"
    ? candidate.category.trim().toLowerCase()
    : "";
  const category: GenerationCategory = categories.has(proposedCategory)
    ? proposedCategory as GenerationCategory
    : "experiment";
  return { title, category };
}
