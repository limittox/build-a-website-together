import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { App } from "./App";

describe("App", () => {
  it("mounts the permanent control interface", () => {
    render(<App />);
    expect(screen.getByRole("main", { name: "Build a Website Together" }))
      .toHaveTextContent("React control interface");
  });
});
