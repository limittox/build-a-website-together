import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { ControlPlaneErrorBoundary } from "./ControlPlaneErrorBoundary";

function ThrowingChild(): never {
  throw new Error("render failed");
}

describe("ControlPlaneErrorBoundary", () => {
  it("offers an injected reload action after an uncaught render failure", async () => {
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const reload = vi.fn();
    const user = userEvent.setup();

    render(
      <ControlPlaneErrorBoundary onReload={reload}>
        <ThrowingChild />
      </ControlPlaneErrorBoundary>,
    );

    expect(screen.getByRole("alert")).toHaveTextContent(
      "The control interface needs to reload.",
    );
    expect(screen.getByText(
      "The generated website and queue are still separate from this screen.",
    )).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Reload" }));

    expect(reload).toHaveBeenCalledOnce();
    consoleError.mockRestore();
  });
});
