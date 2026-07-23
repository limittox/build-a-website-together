// @vitest-environment node

import { describe, expect, it } from "vitest";
import {
  fallbackGenerationTitle,
  normalizeGenerationMetadata,
} from "../../../src/releases/generation-metadata";

describe("generation metadata", () => {
  it("accepts a cleaned AI title and case-normalized fixed category", () => {
    expect(normalizeGenerationMetadata("prompt", {
      title: "  Neon\u0000   Chess  ",
      category: "GAME",
    })).toEqual({ title: "Neon Chess", category: "game" });
  });

  it("falls back for missing, overlong, or invalid metadata", () => {
    const prompt = "Build a collaborative horse drawing canvas for everyone";
    expect(normalizeGenerationMetadata(prompt, {
      title: "x".repeat(81),
      category: "social-network",
    })).toEqual({
      title: "Build a collaborative horse drawing canvas",
      category: "experiment",
    });
  });

  it("uses an explicit empty-prompt fallback and counts Unicode code points", () => {
    expect(fallbackGenerationTitle(" \u0000 ")).toBe("Untitled generation");
    expect(normalizeGenerationMetadata("fallback", {
      title: "🐴".repeat(80),
      category: "art",
    }).title).toBe("🐴".repeat(80));
  });
});
