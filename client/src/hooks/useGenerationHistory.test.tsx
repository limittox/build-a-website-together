import { StrictMode } from "react";
import { act, render, renderHook, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ReleaseHistoryResponse } from "../../../src/shared/contracts";
import {
  useGenerationHistory,
  type GenerationHistoryState,
} from "./useGenerationHistory";

const mocks = vi.hoisted(() => ({
  getHistory: vi.fn(),
}));

vi.mock("../api/control-api", () => ({
  errorMessage: (error: unknown, fallback?: string) => (
    error instanceof Error && error.message ? error.message : fallback ?? "Unexpected error"
  ),
  getHistory: mocks.getHistory,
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

function history(releaseId = "release-live"): ReleaseHistoryResponse {
  return {
    currentReleaseId: releaseId,
    currentReleaseRevision: 1,
    historySiteUrl: "https://history.example/",
    items: [{
      jobId: `job-${releaseId}`,
      releaseId,
      prompt: "Build the current generation",
      title: "Build the current generation",
      category: "experiment",
      status: "published",
      publishedAt: "2026-07-22T01:00:00.000Z",
      available: true,
      current: true,
      thumbnailState: "pending",
    }],
  };
}

describe("useGenerationHistory", () => {
  beforeEach(() => {
    mocks.getHistory.mockReset();
  });

  it("loads history automatically when enabled", async () => {
    const response = history();
    mocks.getHistory.mockResolvedValue(response);

    const { result } = renderHook(() => useGenerationHistory(true));

    expect(result.current.loading).toBe(true);
    await waitFor(() => expect(result.current.data).toEqual(response));
    expect(result.current.loading).toBe(false);
    expect(result.current.error).toBeUndefined();
    expect(mocks.getHistory).toHaveBeenCalledOnce();
    expect(mocks.getHistory).toHaveBeenCalledWith(expect.any(AbortSignal));
  });

  it("starts automatically only after it becomes enabled", async () => {
    mocks.getHistory.mockResolvedValue(history());
    const { result, rerender } = renderHook(
      ({ enabled }) => useGenerationHistory(enabled),
      { initialProps: { enabled: false } },
    );

    expect(mocks.getHistory).not.toHaveBeenCalled();
    expect(result.current.loading).toBe(false);
    rerender({ enabled: true });

    await waitFor(() => expect(result.current.data).toBeDefined());
    expect(mocks.getHistory).toHaveBeenCalledOnce();
  });

  it("coalesces overlapping refreshes into exactly one trailing reconciliation", async () => {
    const pending = deferred<ReleaseHistoryResponse>();
    const trailing = deferred<ReleaseHistoryResponse>();
    mocks.getHistory
      .mockReturnValueOnce(pending.promise)
      .mockReturnValueOnce(trailing.promise);
    const { result } = renderHook(() => useGenerationHistory(false));

    let first: Promise<void> | undefined;
    let second: Promise<void> | undefined;
    act(() => {
      first = result.current.refresh();
      second = result.current.refresh();
      void result.current.refresh();
    });

    expect(first).toBe(second);
    expect(mocks.getHistory).toHaveBeenCalledOnce();
    await act(async () => {
      pending.resolve(history("release-stale"));
      await first;
    });
    await waitFor(() => expect(mocks.getHistory).toHaveBeenCalledTimes(2));
    expect(result.current.loading).toBe(true);

    await act(async () => {
      trailing.resolve(history("release-fresh"));
      await trailing.promise;
    });
    await waitFor(() => expect(result.current.data?.currentReleaseId).toBe("release-fresh"));
    expect(mocks.getHistory).toHaveBeenCalledTimes(2);
    expect(result.current.loading).toBe(false);
  });

  it("retains successful data when a later refresh fails, then clears the error on success", async () => {
    const first = history("release-one");
    const replacement = history("release-two");
    mocks.getHistory
      .mockResolvedValueOnce(first)
      .mockRejectedValueOnce(new Error("archive offline"))
      .mockResolvedValueOnce(replacement);
    const { result } = renderHook(() => useGenerationHistory(true));
    await waitFor(() => expect(result.current.data).toEqual(first));

    await act(async () => {
      await result.current.refresh();
    });
    expect(result.current.data).toEqual(first);
    expect(result.current.error).toBe("archive offline");

    await act(async () => {
      await result.current.refresh();
    });
    expect(result.current.data).toEqual(replacement);
    expect(result.current.error).toBeUndefined();
  });

  it("uses the history fallback for non-Error failures", async () => {
    mocks.getHistory.mockRejectedValue("offline");
    const { result } = renderHook(() => useGenerationHistory(true));

    await waitFor(() => {
      expect(result.current.error).toBe("History is temporarily unavailable.");
    });
  });

  it("aborts cleanup and cannot overwrite a fresh remount with a late result", async () => {
    const pending = deferred<ReleaseHistoryResponse>();
    const replacement = deferred<ReleaseHistoryResponse>();
    mocks.getHistory
      .mockReturnValueOnce(pending.promise)
      .mockReturnValueOnce(replacement.promise);
    function Harness() {
      const value = useGenerationHistory(true);
      return <output>{value.data?.currentReleaseId ?? "empty"}</output>;
    }
    const firstView = render(<Harness />);
    const signal = mocks.getHistory.mock.calls[0]?.[0] as AbortSignal;

    firstView.unmount();
    expect(signal.aborted).toBe(true);
    render(<Harness />);
    await act(async () => {
      replacement.resolve(history("release-fresh"));
      await replacement.promise;
    });
    expect(await screen.findByText("release-fresh")).toBeInTheDocument();

    await act(async () => {
      pending.resolve(history("release-stale-late"));
      await pending.promise;
    });
    expect(screen.getByText("release-fresh")).toBeInTheDocument();
    expect(screen.queryByText("release-stale-late")).not.toBeInTheDocument();
  });

  it("replaces an aborted StrictMode setup request", async () => {
    const first = deferred<ReleaseHistoryResponse>();
    const replacement = deferred<ReleaseHistoryResponse>();
    const trailing = deferred<ReleaseHistoryResponse>();
    mocks.getHistory
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(replacement.promise)
      .mockReturnValueOnce(trailing.promise);
    let current: GenerationHistoryState | undefined;
    function Harness() {
      current = useGenerationHistory(true);
      return null;
    }

    render(<StrictMode><Harness /></StrictMode>);

    expect(mocks.getHistory).toHaveBeenCalledTimes(2);
    const firstSignal = mocks.getHistory.mock.calls[0]?.[0] as AbortSignal;
    const replacementSignal = mocks.getHistory.mock.calls[1]?.[0] as AbortSignal;
    expect(firstSignal.aborted).toBe(true);
    expect(replacementSignal.aborted).toBe(false);

    await act(async () => {
      first.resolve(history("release-stale"));
      await first.promise;
    });
    expect(current?.data).toBeUndefined();

    act(() => {
      void current?.refresh();
    });
    expect(mocks.getHistory).toHaveBeenCalledTimes(2);

    await act(async () => {
      replacement.resolve(history("release-replacement"));
      await replacement.promise;
    });
    await waitFor(() => expect(mocks.getHistory).toHaveBeenCalledTimes(3));

    await act(async () => {
      trailing.resolve(history("release-fresh"));
      await trailing.promise;
    });
    expect(current?.data?.currentReleaseId).toBe("release-fresh");
  });
});
