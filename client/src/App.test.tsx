import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { App, withRelease } from "./App";

vi.mock("./hooks/useQueueEvents", () => ({
  useQueueEvents: () => "connected",
}));

vi.mock("./api/control-api", () => ({
  errorMessage: (_error: unknown, fallback?: string) => fallback ?? "Unexpected error",
  getConfig: vi.fn(() => new Promise(() => undefined)),
  getState: vi.fn(() => new Promise(() => undefined)),
}));

describe("App", () => {
  it("mounts the isolated live frame and queue shell", () => {
    render(<App />);
    expect(screen.getByTitle("The shared generated website")).toHaveAttribute(
      "sandbox",
      expect.stringContaining("allow-scripts"),
    );
    expect(screen.getByRole("main", { name: "Build a Website Together" }))
      .toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Ready\s*History/ })).toBeDisabled();
  });

  it("sets the release query parameter without dropping existing parameters", () => {
    expect(withRelease("https://site.example/?theme=dark", "release-7"))
      .toBe("https://site.example/?theme=dark&release=release-7");
  });
});
