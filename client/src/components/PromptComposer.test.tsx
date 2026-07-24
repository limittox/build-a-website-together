import { act, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ComponentProps } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { PromptAcceptedResponse } from "../../../src/shared/contracts";
import { PromptComposer } from "./PromptComposer";

const mocks = vi.hoisted(() => ({
  submitPrompt: vi.fn(),
}));

vi.mock("../api/control-api", () => ({
  errorMessage: (error: unknown) => error instanceof Error && error.message
    ? error.message
    : "The control interface hit an unexpected error.",
  submitPrompt: mocks.submitPrompt,
}));

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
}

function deferred<T>(): Deferred<T> {
  let resolve: ((value: T) => void) | undefined;
  const promise = new Promise<T>((promiseResolve) => {
    resolve = promiseResolve;
  });
  if (!resolve) throw new Error("Deferred promise was not initialized.");
  return { promise, resolve };
}

function accepted(queuePosition = 1): PromptAcceptedResponse {
  return {
    job: {
      id: "job-1",
      prompt: "Add a garden",
      status: "queued",
      createdAt: "2026-07-22T00:00:00.000Z",
    },
    queuePosition,
  };
}

function renderComposer(props: Partial<ComponentProps<typeof PromptComposer>> = {}) {
  const onAccepted = vi.fn();
  const user = userEvent.setup();
  render(
    <PromptComposer
      maxPromptLength={8_000}
      activity="Say what should happen next."
      previewing={false}
      onAccepted={onAccepted}
      {...props}
    />,
  );
  return { input: screen.getByLabelText("Describe the next change"), onAccepted, user };
}

describe("PromptComposer", () => {
  beforeEach(() => {
    mocks.submitPrompt.mockReset();
  });

  it("keeps an explicit accessible name when the compact layout hides its text", () => {
    renderComposer();

    expect(screen.getByRole("button", { name: "Build it" }))
      .toHaveAttribute("aria-label", "Build it");
    expect(document.querySelector(".submit-arrow")).toHaveAttribute("aria-hidden", "true");
  });

  it("submits a trimmed prompt and reports the next queue position", async () => {
    mocks.submitPrompt.mockResolvedValue(accepted());
    const { input, onAccepted, user } = renderComposer();

    await user.type(input, "  draw a horse  ");
    await user.click(screen.getByRole("button", { name: "Build it" }));

    expect(mocks.submitPrompt).toHaveBeenCalledWith("draw a horse", expect.any(AbortSignal));
    expect(input).toHaveValue("");
    expect(onAccepted).toHaveBeenCalledOnce();
    expect(screen.getByRole("status")).toHaveTextContent("Your build is next");
  });

  it("caps drafts by Unicode code points instead of UTF-16 code units", () => {
    const { input } = renderComposer({ maxPromptLength: 3 });

    fireEvent.change(input, { target: { value: "🙂🙂🙂🙂" } });

    expect(input).toHaveValue("🙂🙂🙂");
  });

  it("reports a later queue position", async () => {
    mocks.submitPrompt.mockResolvedValue(accepted(3));
    const { input, user } = renderComposer();

    await user.type(input, "Add a garden");
    await user.click(screen.getByRole("button", { name: "Build it" }));

    expect(screen.getByRole("status")).toHaveTextContent(
      "Queued in position 3. It will publish automatically.",
    );
  });

  it("preserves the draft when submission is rejected", async () => {
    mocks.submitPrompt.mockRejectedValue(new Error("The queue is full."));
    const { input, user } = renderComposer();

    await user.type(input, "Keep this draft");
    await user.click(screen.getByRole("button", { name: "Build it" }));

    expect(input).toHaveValue("Keep this draft");
    expect(screen.getByRole("status")).toHaveTextContent("The queue is full.");
  });

  it.each([
    ["Ctrl", "{Control>}{Enter}{/Control}"],
    ["Command", "{Meta>}{Enter}{/Meta}"],
  ])("submits with %s+Enter", async (_name, keys) => {
    mocks.submitPrompt.mockResolvedValue(accepted());
    const { input, user } = renderComposer();

    await user.type(input, "Keyboard submission");
    await user.keyboard(keys);

    expect(mocks.submitPrompt).toHaveBeenCalledWith("Keyboard submission", expect.any(AbortSignal));
  });

  it("blocks duplicate submissions while the first request is pending", async () => {
    const pending = deferred<PromptAcceptedResponse>();
    mocks.submitPrompt.mockReturnValue(pending.promise);
    const { input, user } = renderComposer();

    await user.type(input, "One request only");
    await user.click(screen.getByRole("button", { name: "Build it" }));
    await user.click(screen.getByRole("button", { name: "Build it" }));

    expect(mocks.submitPrompt).toHaveBeenCalledOnce();
    pending.resolve(accepted());
  });

  it("preserves a newer draft typed while the accepted request is pending", async () => {
    const pending = deferred<PromptAcceptedResponse>();
    mocks.submitPrompt.mockReturnValue(pending.promise);
    const { input, onAccepted, user } = renderComposer();

    await user.type(input, "First accepted draft");
    await user.click(screen.getByRole("button", { name: "Build it" }));
    await user.type(input, " and the next idea");
    expect(input).toHaveValue("First accepted draft and the next idea");

    await act(async () => {
      pending.resolve(accepted());
      await pending.promise;
    });

    expect(input).toHaveValue("First accepted draft and the next idea");
    expect(onAccepted).toHaveBeenCalledOnce();
    expect(screen.getByRole("status")).toHaveTextContent("Your build is next");
  });

  it("blocks two synchronous form submissions before React rerenders", async () => {
    const pending = deferred<PromptAcceptedResponse>();
    mocks.submitPrompt.mockReturnValue(pending.promise);
    const { input, user } = renderComposer();

    await user.type(input, "One synchronous request only");
    const form = input.closest("form");
    if (!form) throw new Error("Prompt input is not inside a form.");
    act(() => {
      form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
      form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });

    expect(mocks.submitPrompt).toHaveBeenCalledOnce();
    await act(async () => {
      pending.resolve(accepted());
      await pending.promise;
    });
  });

  it("does not apply a late success after unmount aborts the request", async () => {
    const pending = deferred<PromptAcceptedResponse>();
    mocks.submitPrompt.mockReturnValue(pending.promise);
    const onAccepted = vi.fn();
    const user = userEvent.setup();
    const { unmount } = render(
      <PromptComposer
        maxPromptLength={8_000}
        activity="Say what should happen next."
        previewing={false}
        onAccepted={onAccepted}
      />,
    );
    const input = screen.getByLabelText("Describe the next change");
    await user.type(input, "Do not publish after unmount");
    await user.click(screen.getByRole("button", { name: "Build it" }));
    const signal = mocks.submitPrompt.mock.calls[0]?.[1] as AbortSignal;
    const focus = vi.spyOn(input, "focus");

    unmount();
    expect(signal.aborted).toBe(true);
    await act(async () => {
      pending.resolve(accepted());
      await pending.promise;
    });

    expect(onAccepted).not.toHaveBeenCalled();
    expect(focus).not.toHaveBeenCalled();
  });

  it("disables prompting while an archive preview is open", async () => {
    const { input } = renderComposer({ previewing: true });

    expect(input).toBeDisabled();
    expect(screen.getByRole("button", { name: "Build it" })).toBeDisabled();
    expect(screen.getByRole("status")).toHaveTextContent(
      "Return to live before prompting a new change.",
    );
  });

  it("restores the default copy when returning live", () => {
    const { rerender } = render(
      <PromptComposer
        maxPromptLength={8_000}
        activity="Say what should happen next."
        previewing
        onAccepted={vi.fn()}
      />,
    );

    rerender(
      <PromptComposer
        maxPromptLength={8_000}
        activity="Say what should happen next."
        previewing={false}
        onAccepted={vi.fn()}
      />,
    );

    expect(screen.getByRole("status")).toHaveTextContent(defaultMessage);
  });
});

const defaultMessage = "Every build goes live automatically.";
