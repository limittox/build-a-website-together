import { StrictMode } from "react";
import { act, cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type {
  ControlConfigResponse,
  ControlStateResponse,
  ReleaseHistoryResponse,
} from "../../src/shared/contracts";
import { App, withRelease } from "./App";

const mocks = vi.hoisted(() => ({
  getConfig: vi.fn(),
  getHistory: vi.fn(),
  getState: vi.fn(),
  stateChanged: undefined as (() => void) | undefined,
  connection: "connected" as "connecting" | "connected" | "reconnecting",
}));

vi.mock("./hooks/useQueueEvents", () => ({
  useQueueEvents: (onStateChanged: () => void) => {
    mocks.stateChanged = onStateChanged;
    return mocks.connection;
  },
}));

vi.mock("./api/control-api", () => ({
  errorMessage: (error: unknown, fallback?: string) => (
    error instanceof Error && error.message ? error.message : fallback ?? "Unexpected error"
  ),
  getConfig: mocks.getConfig,
  getHistory: mocks.getHistory,
  getState: mocks.getState,
}));

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (reason: unknown) => void;
}

function deferred<T>(): Deferred<T> {
  let resolve: ((value: T) => void) | undefined;
  let reject: ((reason: unknown) => void) | undefined;
  const promise = new Promise<T>((promiseResolve, promiseReject) => {
    resolve = promiseResolve;
    reject = promiseReject;
  });
  if (!resolve || !reject) throw new Error("Deferred promise was not initialized.");
  return { promise, resolve, reject };
}

function config(publicSiteUrl = "https://site.example/live?theme=dark"): ControlConfigResponse {
  return {
    publicSiteUrl,
    maxPromptLength: 8_000,
    rateLimitMax: 10,
    rateLimitWindowMs: 60_000,
  };
}

function state(currentReleaseId = "release-7"): ControlStateResponse {
  return {
    version: 1,
    currentReleaseId,
    jobs: [],
  };
}

function history(currentReleaseId = "release-7"): ReleaseHistoryResponse {
  return {
    currentReleaseId,
    historySiteUrl: "https://history.example/",
    items: [{
      jobId: "job-old",
      releaseId: "release-old",
      prompt: "Old generation",
      status: "published",
      publishedAt: "2026-07-22T01:00:00.000Z",
      available: true,
      current: false,
    }],
  };
}

async function settle<T>(pending: Deferred<T>, value: T): Promise<void> {
  await act(async () => {
    pending.resolve(value);
    await pending.promise;
  });
}

async function fail<T>(pending: Deferred<T>, reason: unknown): Promise<void> {
  await act(async () => {
    pending.reject(reason);
    await pending.promise.catch(() => undefined);
  });
}

describe("App", () => {
  beforeEach(() => {
    cleanup();
    mocks.getConfig.mockReset();
    mocks.getHistory.mockReset();
    mocks.getState.mockReset();
    mocks.getHistory.mockResolvedValue(history());
    mocks.stateChanged = undefined;
    mocks.connection = "connected";
  });

  it("loads configuration and state into the isolated release frame", async () => {
    const configRequest = deferred<ControlConfigResponse>();
    const stateRequest = deferred<ControlStateResponse>();
    mocks.getConfig.mockReturnValueOnce(configRequest.promise);
    mocks.getState.mockReturnValueOnce(stateRequest.promise);

    render(<App />);
    const frame = screen.getByTitle("The shared generated website");
    expect(frame).not.toHaveAttribute("src");
    expect(screen.getByRole("button", { name: "Ready History" })).toBeDisabled();

    await settle(configRequest, config());
    await settle(stateRequest, state());

    expect(frame).toHaveAttribute(
      "src",
      "https://site.example/live?theme=dark&release=release-7",
    );
    expect(mocks.getConfig).toHaveBeenCalledOnce();
    expect(mocks.getState).toHaveBeenCalledOnce();
  });

  it("keeps a word boundary between the connection label and History", () => {
    mocks.connection = "connecting";
    mocks.getConfig.mockReturnValueOnce(deferred<ControlConfigResponse>().promise);
    mocks.getState.mockReturnValueOnce(deferred<ControlStateResponse>().promise);

    render(<App />);

    expect(screen.getByRole("button", { name: "Connecting History" })).toBeDisabled();
  });

  it("replaces aborted StrictMode setup requests and ignores their late results", async () => {
    const firstConfig = deferred<ControlConfigResponse>();
    const replacementConfig = deferred<ControlConfigResponse>();
    const firstState = deferred<ControlStateResponse>();
    const replacementState = deferred<ControlStateResponse>();
    mocks.getConfig
      .mockReturnValueOnce(firstConfig.promise)
      .mockReturnValueOnce(replacementConfig.promise);
    mocks.getState
      .mockReturnValueOnce(firstState.promise)
      .mockReturnValueOnce(replacementState.promise);

    render(<StrictMode><App /></StrictMode>);

    expect(mocks.getConfig).toHaveBeenCalledTimes(2);
    expect(mocks.getState).toHaveBeenCalledTimes(2);
    const firstConfigSignal = mocks.getConfig.mock.calls[0]?.[0] as AbortSignal;
    const replacementConfigSignal = mocks.getConfig.mock.calls[1]?.[0] as AbortSignal;
    const firstStateSignal = mocks.getState.mock.calls[0]?.[0] as AbortSignal;
    const replacementStateSignal = mocks.getState.mock.calls[1]?.[0] as AbortSignal;
    expect(firstConfigSignal.aborted).toBe(true);
    expect(firstStateSignal.aborted).toBe(true);
    expect(replacementConfigSignal.aborted).toBe(false);
    expect(replacementStateSignal.aborted).toBe(false);

    await settle(firstConfig, config("https://stale.example/"));
    await settle(firstState, state("stale-release"));
    expect(screen.getByTitle("The shared generated website")).not.toHaveAttribute("src");

    await settle(replacementConfig, config("https://fresh.example/"));
    await settle(replacementState, state("fresh-release"));
    expect(screen.getByTitle("The shared generated website"))
      .toHaveAttribute("src", "https://fresh.example/?release=fresh-release");
  });

  it("deduplicates state refreshes and gates history refreshes until config loads", async () => {
    const configRequest = deferred<ControlConfigResponse>();
    const activeStateRequest = deferred<ControlStateResponse>();
    mocks.getConfig.mockReturnValueOnce(configRequest.promise);
    mocks.getState.mockReturnValueOnce(activeStateRequest.promise);

    render(<App />);
    expect(mocks.stateChanged).toBeTypeOf("function");
    act(() => {
      mocks.stateChanged?.();
      mocks.stateChanged?.();
    });
    expect(mocks.getState).toHaveBeenCalledOnce();
    expect(mocks.getHistory).not.toHaveBeenCalled();

    await settle(activeStateRequest, state());
    const nextStateRequest = deferred<ControlStateResponse>();
    mocks.getState.mockReturnValueOnce(nextStateRequest.promise);
    act(() => {
      void mocks.stateChanged?.();
    });
    expect(mocks.getState).toHaveBeenCalledTimes(2);
    expect(mocks.getHistory).not.toHaveBeenCalled();

    await settle(configRequest, config());
    expect(mocks.getHistory).toHaveBeenCalledOnce();
    await settle(nextStateRequest, state("release-8"));

    const finalStateRequest = deferred<ControlStateResponse>();
    mocks.getState.mockReturnValueOnce(finalStateRequest.promise);
    act(() => {
      void mocks.stateChanged?.();
    });
    expect(mocks.getState).toHaveBeenCalledTimes(3);
    expect(mocks.getHistory).toHaveBeenCalledTimes(2);
    await settle(finalStateRequest, state("release-9"));
  });

  it("opens the archive with close-button focus and restores toggle focus on Escape", async () => {
    const configRequest = deferred<ControlConfigResponse>();
    const stateRequest = deferred<ControlStateResponse>();
    mocks.getConfig.mockReturnValueOnce(configRequest.promise);
    mocks.getState.mockReturnValueOnce(stateRequest.promise);
    const user = userEvent.setup();
    render(<App />);
    await settle(configRequest, config());
    await settle(stateRequest, state());
    const toggle = screen.getByRole("button", { name: "Ready History" });

    await user.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByRole("button", { name: "Close history" })).toHaveFocus();

    await user.keyboard("{Escape}");
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(toggle).toHaveFocus();
  });

  it.each([
    {
      name: "configuration failure",
      rejectConfig: true,
      expected: "Configuration error: configuration unavailable",
      absent: "Queue error:",
    },
    {
      name: "state failure",
      rejectConfig: false,
      expected: "Queue error: queue unavailable",
      absent: "Configuration error:",
    },
  ])("reports a $name independently", async ({ rejectConfig, expected, absent }) => {
    const configRequest = deferred<ControlConfigResponse>();
    const stateRequest = deferred<ControlStateResponse>();
    mocks.getConfig.mockReturnValueOnce(configRequest.promise);
    mocks.getState.mockReturnValueOnce(stateRequest.promise);
    render(<App />);

    if (rejectConfig) {
      await fail(configRequest, new Error("configuration unavailable"));
      await settle(stateRequest, state());
    } else {
      await settle(configRequest, config());
      await fail(stateRequest, new Error("queue unavailable"));
    }

    expect(screen.getByText(expected)).toHaveAttribute("role", "status");
    expect(screen.queryByText(new RegExp(absent))).not.toBeInTheDocument();
  });

  it("keeps the live iframe, queue state, and composer available when history fails", async () => {
    const configRequest = deferred<ControlConfigResponse>();
    const stateRequest = deferred<ControlStateResponse>();
    mocks.getConfig.mockReturnValueOnce(configRequest.promise);
    mocks.getState.mockReturnValueOnce(stateRequest.promise);
    mocks.getHistory.mockRejectedValueOnce(new Error("history unavailable"));
    const user = userEvent.setup();
    render(<App />);

    await settle(configRequest, config());
    await settle(stateRequest, state());
    await user.click(screen.getByRole("button", { name: "Ready History" }));

    expect(await screen.findByText("history unavailable")).toBeInTheDocument();
    expect(screen.getByTitle("The shared generated website")).toHaveAttribute(
      "src",
      "https://site.example/live?theme=dark&release=release-7",
    );
    expect(screen.getAllByText("Say what should happen next.")).toHaveLength(2);
    expect(screen.getByLabelText("Describe the next change")).toBeEnabled();
  });

  it("aborts active requests on unmount and ignores late resolutions", async () => {
    const configRequest = deferred<ControlConfigResponse>();
    const stateRequest = deferred<ControlStateResponse>();
    mocks.getConfig.mockReturnValueOnce(configRequest.promise);
    mocks.getState.mockReturnValueOnce(stateRequest.promise);
    const { unmount } = render(<App />);
    const configSignal = mocks.getConfig.mock.calls[0]?.[0] as AbortSignal;
    const stateSignal = mocks.getState.mock.calls[0]?.[0] as AbortSignal;

    unmount();
    expect(configSignal.aborted).toBe(true);
    expect(stateSignal.aborted).toBe(true);
    await settle(configRequest, config("https://late.example/"));
    await settle(stateRequest, state("late-release"));
    expect(screen.queryByTitle("The shared generated website")).not.toBeInTheDocument();
  });

  it("sets the release query parameter without dropping existing parameters", () => {
    expect(withRelease("https://site.example/?theme=dark", "release-7"))
      .toBe("https://site.example/?theme=dark&release=release-7");
  });
});
