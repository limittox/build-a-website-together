import { StrictMode } from "react";
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type {
  ControlConfigResponse,
  ControlStateResponse,
  PublicJob,
  ReleaseHistoryItem,
  ReleaseHistoryResponse,
} from "../../src/shared/contracts";
import { App, withRelease } from "./App";

const mocks = vi.hoisted(() => ({
  getConfig: vi.fn(),
  getHistory: vi.fn(),
  getState: vi.fn(),
  submitPrompt: vi.fn(),
}));

vi.mock("./api/control-api", () => ({
  errorMessage: (error: unknown, fallback?: string) => (
    error instanceof Error && error.message ? error.message : fallback ?? "Unexpected error"
  ),
  getConfig: mocks.getConfig,
  getHistory: mocks.getHistory,
  getState: mocks.getState,
  submitPrompt: mocks.submitPrompt,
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

type EventListenerValue = EventListenerOrEventListenerObject;

class FakeEventSource {
  static instances: FakeEventSource[] = [];

  readonly url: string;
  readonly withCredentials = false;
  readyState = 0;
  onopen: ((event: Event) => void) | null = null;
  onerror: ((event: Event) => void) | null = null;
  closed = false;
  private readonly listeners = new Map<string, Set<EventListenerValue>>();

  constructor(url: string | URL) {
    this.url = url.toString();
    FakeEventSource.instances.push(this);
  }

  addEventListener(type: string, listener: EventListenerValue | null): void {
    if (!listener) return;
    const listeners = this.listeners.get(type) ?? new Set<EventListenerValue>();
    listeners.add(listener);
    this.listeners.set(type, listeners);
  }

  removeEventListener(type: string, listener: EventListenerValue | null): void {
    if (listener) this.listeners.get(type)?.delete(listener);
  }

  emit(type: string): void {
    const event = new Event(type);
    for (const listener of this.listeners.get(type) ?? []) {
      if (typeof listener === "function") listener(event);
      else listener.handleEvent(event);
    }
  }

  open(): void {
    this.readyState = 1;
    this.onopen?.(new Event("open"));
  }

  fail(): void {
    this.readyState = 0;
    this.onerror?.(new Event("error"));
  }

  close(): void {
    this.closed = true;
    this.readyState = 2;
  }
}

function config(publicSiteUrl = "https://site.example/live?theme=dark"): ControlConfigResponse {
  return {
    publicSiteUrl,
    maxPromptLength: 8_000,
    rateLimitMax: 10,
    rateLimitWindowMs: 60_000,
  };
}

function releaseRevision(releaseId: string): number {
  const suffix = /-(\d+)$/.exec(releaseId)?.[1];
  return suffix ? Number(suffix) : 1;
}

function state(
  currentReleaseId = "release-live",
  currentReleaseRevision = releaseRevision(currentReleaseId),
  jobs: PublicJob[] = [],
): ControlStateResponse {
  return {
    version: 1,
    currentReleaseId,
    currentReleaseRevision,
    jobs,
  };
}

function publicJob(
  id: string,
  status: PublicJob["status"],
  overrides: Partial<PublicJob> = {},
): PublicJob {
  return {
    id,
    prompt: `Prompt for ${id}`,
    status,
    createdAt: "2026-07-24T01:00:00.000Z",
    ...overrides,
  };
}

function historyItem(
  releaseId: string,
  prompt: string,
  overrides: Partial<ReleaseHistoryItem> = {},
): ReleaseHistoryItem {
  return {
    jobId: `job-${releaseId}`,
    releaseId,
    prompt,
    title: prompt,
    category: "experiment",
    status: "published",
    publishedAt: "2026-07-22T01:00:00.000Z",
    available: true,
    current: false,
    thumbnailState: overrides.thumbnailState ?? (overrides.available === false
      ? "unavailable"
      : "pending"),
    ...overrides,
  };
}

function history(
  currentReleaseId = "release-live",
  currentReleaseRevision = releaseRevision(currentReleaseId),
): ReleaseHistoryResponse {
  return {
    currentReleaseId,
    currentReleaseRevision,
    historySiteUrl: "https://history.example/archive?source=saved",
    items: [
      historyItem(currentReleaseId, "Current generation", { current: true }),
      historyItem("release-old", "Old generation"),
      historyItem("release-expired", "Expired generation", { available: false }),
    ],
  };
}

let currentState: ControlStateResponse;
let currentHistory: ReleaseHistoryResponse;

function latestSource(): FakeEventSource {
  const source = FakeEventSource.instances.at(-1);
  if (!source) throw new Error("EventSource was not created.");
  return source;
}

async function connect(source = latestSource()): Promise<void> {
  await act(async () => {
    source.open();
    await Promise.resolve();
  });
}

async function emitStateChanged(source = latestSource()): Promise<void> {
  await act(async () => {
    source.emit("state_changed");
    await Promise.resolve();
  });
}

async function settle<T>(pending: Deferred<T>, value: T): Promise<void> {
  await act(async () => {
    pending.resolve(value);
    await pending.promise;
  });
}

describe("App", () => {
  beforeEach(() => {
    FakeEventSource.instances = [];
    vi.stubGlobal("EventSource", FakeEventSource);
    vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => (
      window.setTimeout(() => callback(performance.now()), 0)
    ));
    currentState = state();
    currentHistory = history();
    mocks.getConfig.mockReset().mockResolvedValue(config());
    mocks.getState.mockReset().mockImplementation(() => Promise.resolve(currentState));
    mocks.getHistory.mockReset().mockImplementation(() => Promise.resolve(currentHistory));
    mocks.submitPrompt.mockReset();
  });

  it("pins an archive preview across live updates and returns to the newest live release", async () => {
    const user = userEvent.setup();
    render(<App />);
    await connect();
    await screen.findByText("Ready");
    await waitFor(() => expect(mocks.getHistory).toHaveBeenCalledOnce());

    const historyToggle = screen.getByRole("button", { name: /Archive/ });
    await user.click(historyToggle);
    expect(historyToggle).toHaveAttribute("aria-expanded", "true");
    await user.click(screen.getByRole("button", { name: /Old generation/ }));

    const frame = screen.getByTitle("The shared generated website");
    expect(frame).toHaveAttribute(
      "src",
      "https://site.example/live?theme=dark&release=release-live",
    );
    expect(historyToggle).toHaveAttribute("aria-expanded", "true");
    await user.click(screen.getByRole("button", { name: "View generation" }));
    expect(historyToggle).toHaveAttribute("aria-expanded", "false");
    expect(frame).toHaveAttribute(
      "src",
      "https://history.example/archive?source=saved&release=release-old",
    );
    expect(screen.getByText("Viewing an older generation")).toBeInTheDocument();
    expect(screen.getByText(/· Old generation$/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Back to live" })).toHaveFocus();
    expect(screen.getByLabelText("Describe the next change")).toBeDisabled();

    currentState = state("release-live-2");
    await emitStateChanged();
    expect(frame).toHaveAttribute(
      "src",
      "https://history.example/archive?source=saved&release=release-old",
    );

    await user.click(screen.getByRole("button", { name: "Back to live" }));
    await waitFor(() => expect(frame).toHaveAttribute(
      "src",
      "https://site.example/live?theme=dark&release=release-live-2",
    ));
    await waitFor(() => expect(
      screen.getByLabelText("Describe the next change"),
    ).toHaveFocus());
    expect(screen.getByLabelText("Describe the next change")).toBeEnabled();
  });

  it("focuses Back to live after every deliberate archive selection", async () => {
    const user = userEvent.setup();
    render(<App />);
    await connect();
    await screen.findByText("Ready");
    await waitFor(() => expect(mocks.getHistory).toHaveBeenCalledOnce());

    const historyToggle = screen.getByRole("button", { name: /Archive/ });
    await user.click(historyToggle);
    await user.click(screen.getByRole("button", { name: /Old generation/ }));
    await user.click(screen.getByRole("button", { name: "View generation" }));
    const backToLive = screen.getByRole("button", { name: "Back to live" });
    expect(backToLive).toHaveFocus();

    await user.click(historyToggle);
    await user.click(screen.getByRole("button", { name: /Current generation/ }));
    await user.click(screen.getByRole("button", { name: "View generation" }));
    expect(backToLive).toHaveFocus();
    expect(screen.getByTitle("The shared generated website")).toHaveAttribute(
      "src",
      "https://history.example/archive?source=saved&release=release-live",
    );

    await user.click(historyToggle);
    await user.click(screen.getByRole("button", { name: /Current generation/ }));
    await user.click(screen.getByRole("button", { name: "View generation" }));
    expect(backToLive).toHaveFocus();
  });

  it("retains Back to live and the pinned archive when history refresh fails", async () => {
    const user = userEvent.setup();
    render(<App />);
    await connect();
    await screen.findByText("Ready");
    await waitFor(() => expect(mocks.getHistory).toHaveBeenCalledOnce());
    await user.click(screen.getByRole("button", { name: /Archive/ }));
    await user.click(screen.getByRole("button", { name: /Old generation/ }));
    await user.click(screen.getByRole("button", { name: "View generation" }));

    currentState = state("release-live-2");
    mocks.getHistory.mockRejectedValueOnce(new Error("history unavailable"));
    await emitStateChanged();

    expect(screen.getByRole("button", { name: "Back to live" })).toBeInTheDocument();
    expect(screen.getByTitle("The shared generated website")).toHaveAttribute(
      "src",
      "https://history.example/archive?source=saved&release=release-old",
    );

    await user.click(screen.getByRole("button", { name: /Archive/ }));
    expect(await screen.findByText("history unavailable")).toHaveAttribute("role", "status");
    await user.click(screen.getByRole("button", { name: "Close archive" }));

    await user.click(screen.getByRole("button", { name: "Back to live" }));
    await waitFor(() => expect(screen.getByTitle("The shared generated website"))
      .toHaveAttribute(
        "src",
        "https://site.example/live?theme=dark&release=release-live-2",
      ));
  });

  it("keeps retained history usable when queue state fails", async () => {
    mocks.getState.mockRejectedValue(new Error("queue unavailable"));
    const user = userEvent.setup();
    render(<App />);
    await connect();

    expect(await screen.findByText("Shared queue temporarily unavailable."))
      .toBeVisible();
    expect(screen.getByText(/queue unavailable.*still submit a prompt/i)).toBeVisible();
    expect(screen.getByRole("button", { name: "Queue unavailable Archive" })).toBeEnabled();
    expect(screen.queryByText("Ready")).not.toBeInTheDocument();
    expect(screen.getByLabelText("Describe the next change")).toBeEnabled();
    await waitFor(() => expect(mocks.getHistory).toHaveBeenCalledOnce());
    await user.click(screen.getByRole("button", { name: /Archive/ }));
    await user.click(screen.getByRole("button", { name: /Old generation/ }));
    await user.click(screen.getByRole("button", { name: "View generation" }));

    expect(screen.getByTitle("The shared generated website")).toHaveAttribute(
      "src",
      "https://history.example/archive?source=saved&release=release-old",
    );
    expect(screen.getByLabelText("Describe the next change")).toBeDisabled();

    await user.click(screen.getByRole("button", { name: "Back to live" }));
    expect(screen.getByTitle("The shared generated website")).toHaveAttribute(
      "src",
      "https://site.example/live?theme=dark&release=release-live",
    );
    expect(screen.getByLabelText("Describe the next change")).toBeEnabled();
  });

  it("prefers a newer successful history release over retained stale queue state", async () => {
    const staleState = deferred<ControlStateResponse>();
    const newerHistory = deferred<ReleaseHistoryResponse>();
    mocks.getState.mockReturnValueOnce(staleState.promise);
    mocks.getHistory.mockReturnValueOnce(newerHistory.promise);
    render(<App />);
    await connect();

    await settle(staleState, state("release-live", 1));
    expect(screen.getByTitle("The shared generated website")).toHaveAttribute(
      "src",
      "https://site.example/live?theme=dark&release=release-live",
    );

    await settle(newerHistory, history("release-newer", 2));
    expect(screen.getByTitle("The shared generated website")).toHaveAttribute(
      "src",
      "https://site.example/live?theme=dark&release=release-newer",
    );
  });

  it("never rolls newer retained state back when state fails and older history settles", async () => {
    const olderHistory = deferred<ReleaseHistoryResponse>();
    mocks.getState
      .mockResolvedValueOnce(state("release-state-newest", 5))
      .mockRejectedValueOnce(new Error("queue refresh failed"));
    mocks.getHistory
      .mockResolvedValueOnce(history("release-history-old", 3))
      .mockReturnValueOnce(olderHistory.promise);
    render(<App />);
    const source = latestSource();

    await waitFor(() => expect(screen.getByTitle("The shared generated website"))
      .toHaveAttribute(
        "src",
        "https://site.example/live?theme=dark&release=release-state-newest",
      ));
    await waitFor(() => expect(mocks.getHistory).toHaveBeenCalledOnce());

    await emitStateChanged(source);
    expect(await screen.findByText("Shared queue temporarily unavailable."))
      .toBeVisible();
    expect(screen.getByTitle("The shared generated website")).toHaveAttribute(
      "src",
      "https://site.example/live?theme=dark&release=release-state-newest",
    );

    await settle(olderHistory, history("release-history-still-older", 4));
    expect(screen.getByTitle("The shared generated website")).toHaveAttribute(
      "src",
      "https://site.example/live?theme=dark&release=release-state-newest",
    );
  });

  it("chooses state deterministically when retained payload revisions are equal", async () => {
    mocks.getState
      .mockResolvedValueOnce(state("release-state", 6))
      .mockRejectedValueOnce(new Error("queue refresh failed"));
    mocks.getHistory.mockResolvedValue(history("release-history", 6));
    render(<App />);
    const source = latestSource();

    await waitFor(() => expect(screen.getByTitle("The shared generated website"))
      .toHaveAttribute(
        "src",
        "https://site.example/live?theme=dark&release=release-state",
      ));
    await emitStateChanged(source);
    expect(await screen.findByText("Shared queue temporarily unavailable."))
      .toBeVisible();
    await waitFor(() => expect(mocks.getHistory).toHaveBeenCalledTimes(2));
    expect(screen.getByTitle("The shared generated website")).toHaveAttribute(
      "src",
      "https://site.example/live?theme=dark&release=release-state",
    );
  });

  it("shows configuration failure copy while leaving the incomplete shell inert", async () => {
    mocks.getConfig.mockRejectedValue(new Error("configuration unavailable"));
    render(<App />);
    await connect();

    expect(await screen.findByText("Control configuration unavailable."))
      .toBeVisible();
    expect(screen.getByText(/configuration unavailable.*Reload this page/i)).toBeVisible();
    expect(screen.getByRole("button", { name: /Archive/ })).toBeDisabled();
    expect(screen.queryByLabelText("Describe the next change")).not.toBeInTheDocument();
    expect(screen.getByTitle("The shared generated website")).not.toHaveAttribute("src");
    expect(mocks.getHistory).not.toHaveBeenCalled();
  });

  it("keeps exact accessible spacing between connection state and Archive", async () => {
    render(<App />);

    expect(screen.getByRole("button", { name: "Loading queue Archive" })).toBeDisabled();
    await connect();
    expect(await screen.findByRole("button", { name: "Ready Archive" })).toBeEnabled();
  });

  it("shows visible loading state and never reports Ready before queue state succeeds", async () => {
    const configRequest = deferred<ControlConfigResponse>();
    const stateRequest = deferred<ControlStateResponse>();
    mocks.getConfig.mockReturnValueOnce(configRequest.promise);
    mocks.getState.mockReturnValueOnce(stateRequest.promise);
    render(<App />);
    await connect();

    expect(screen.getByText("Loading control configuration…")).toBeVisible();
    expect(screen.getByText("Loading the shared queue…")).toBeVisible();
    expect(screen.getByRole("button", { name: "Loading queue Archive" })).toBeDisabled();
    expect(screen.queryByText("Ready")).not.toBeInTheDocument();

    await settle(configRequest, config());
    expect(await screen.findByLabelText("Describe the next change")).toBeEnabled();
    expect(screen.getByRole("button", { name: "Loading queue Archive" })).toBeEnabled();
    expect(screen.queryByText("Ready")).not.toBeInTheDocument();

    await settle(stateRequest, state());
    expect(await screen.findByRole("button", { name: "Ready Archive" })).toBeEnabled();
    expect(screen.queryByText("Loading the shared queue…")).not.toBeInTheDocument();
  });

  it("keeps the live frame and composer usable when the initial history load fails", async () => {
    mocks.getHistory.mockRejectedValueOnce(new Error("history unavailable"));
    const user = userEvent.setup();
    render(<App />);
    await connect();

    expect(screen.getByTitle("The shared generated website")).toHaveAttribute(
      "src",
      "https://site.example/live?theme=dark&release=release-live",
    );
    expect(screen.getByLabelText("Describe the next change")).toBeEnabled();

    await user.click(screen.getByRole("button", { name: "Ready Archive" }));
    expect(await screen.findByText("history unavailable")).toHaveAttribute("role", "status");
  });

  it("restores the header toggle on both Close and Escape before hiding the archive", async () => {
    const user = userEvent.setup();
    render(<App />);
    await connect();
    const toggle = await screen.findByRole("button", { name: "Ready Archive" });

    await user.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    expect(toggle).toHaveAttribute("aria-controls", "generation-archive");
    expect(screen.getByRole("heading", { name: "Explore generations" })).toHaveFocus();
    const close = screen.getByRole("button", { name: "Close archive" });

    await user.click(close);
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(toggle).toHaveFocus();
    expect(screen.queryByRole("dialog", { name: "Explore generations" })).not.toBeInTheDocument();

    await user.click(toggle);
    expect(screen.getByRole("heading", { name: "Explore generations" })).toHaveFocus();

    await user.keyboard("{Escape}");
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(toggle).toHaveFocus();
    expect(screen.queryByRole("dialog", { name: "Explore generations" })).not.toBeInTheDocument();
  });

  it("keeps selected live details through a state-first SSE refresh and binds the release", async () => {
    const user = userEvent.setup();
    const running = publicJob("live-build", "running", { prompt: "Building prompt" });
    const queued = publicJob("queued-build", "queued", {
      prompt: "Queued prompt",
      createdAt: "2026-07-24T01:01:00.000Z",
    });
    currentState = state("release-live", 1, [running, queued]);
    render(<App />);
    await connect();
    await screen.findByRole("button", { name: /Building.*Archive/ });
    await waitFor(() => expect(mocks.getHistory).toHaveBeenCalledOnce());

    await user.click(screen.getByRole("button", { name: /Archive/ }));
    expect(screen.getByRole("button", { name: /Building prompt Building/ })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Queued prompt Queued #1/ })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /Building prompt Building/ }));
    expect(screen.getByRole("heading", { name: "Building prompt" })).toHaveFocus();

    const stateRefresh = deferred<ControlStateResponse>();
    const historyRefresh = deferred<ReleaseHistoryResponse>();
    mocks.getState.mockReturnValueOnce(stateRefresh.promise);
    mocks.getHistory.mockReturnValueOnce(historyRefresh.promise);
    const published = historyItem("release-live-build", "Published title", {
      jobId: running.id,
      title: "Published title",
      publishedAt: "2026-07-24T01:02:00.000Z",
    });
    const nextState = state("release-live", 1, [
      { ...running, status: "published", releaseId: published.releaseId },
      queued,
    ]);
    const nextHistory = {
      ...currentHistory,
      items: [published, ...currentHistory.items],
    };

    await emitStateChanged();
    await settle(stateRefresh, nextState);

    expect(screen.getByRole("heading", { name: "Building prompt" })).toBeInTheDocument();
    expect(screen.getByText("Build status").nextElementSibling).toHaveTextContent("Building");
    expect(screen.queryByRole("button", { name: "View generation" })).not.toBeInTheDocument();

    await settle(historyRefresh, nextHistory);

    expect(screen.queryByRole("button", { name: /Building/ })).not.toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Published title" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "View generation" })).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "All generations" }));
    expect(screen.getByRole("dialog", { name: "Explore generations" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Published title/ }))
      .toHaveAttribute("aria-pressed", "false");
    expect(screen.getByRole("button", { name: /Queued prompt Queued #1/ })).toBeInTheDocument();
    expect(screen.getByTitle("The shared generated website")).toHaveAttribute(
      "src",
      "https://site.example/live?theme=dark&release=release-live",
    );
    expect(screen.queryByRole("button", { name: "Back to live" })).not.toBeInTheDocument();
  });

  it("reveals a history refresh error and recovers focus after a state-first publication", async () => {
    const user = userEvent.setup();
    const running = publicJob("failed-history-refresh", "running", {
      prompt: "Build before history fails",
    });
    currentState = state("release-live", 1, [running]);
    render(<App />);
    await connect();
    await screen.findByRole("button", { name: /Building.*Archive/ });
    await waitFor(() => expect(mocks.getHistory).toHaveBeenCalledOnce());

    await user.click(screen.getByRole("button", { name: /Archive/ }));
    await user.click(
      screen.getByRole("button", { name: /Build before history fails Building/ }),
    );

    const stateRefresh = deferred<ControlStateResponse>();
    const historyRefresh = deferred<ReleaseHistoryResponse>();
    mocks.getState.mockReturnValueOnce(stateRefresh.promise);
    mocks.getHistory.mockReturnValueOnce(historyRefresh.promise);
    const publishedState = state("release-live", 1, [{
      ...running,
      status: "published",
      releaseId: "release-history-refresh-failed",
    }]);

    await emitStateChanged();
    await settle(stateRefresh, publishedState);

    expect(screen.getByRole("heading", { name: "Build before history fails" }))
      .toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "View generation" })).not.toBeInTheDocument();

    await act(async () => {
      historyRefresh.reject(new Error("history unavailable after publication"));
      await historyRefresh.promise.catch(() => undefined);
    });

    expect(await screen.findByText("history unavailable after publication"))
      .toHaveAttribute("role", "status");
    expect(screen.queryByRole("heading", { name: "Build before history fails" }))
      .not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Current generation Current" }))
      .toHaveFocus();
  });

  it("makes the underlying frame and controls inert while the archive is open", async () => {
    const user = userEvent.setup();
    render(<App />);
    await connect();
    const toggle = await screen.findByRole("button", { name: "Ready Archive" });
    const composer = screen.getByLabelText("Describe the next change");
    const frame = screen.getByTitle("The shared generated website");

    await user.click(toggle);

    expect(document.querySelector(".control-interface")).toHaveAttribute("inert");
    expect(document.querySelector(".control-interface")).toHaveAttribute("aria-hidden", "true");
    expect(frame).toHaveAttribute("inert");
    expect(document.querySelector(".generation-archive-backdrop")).toHaveAttribute("aria-hidden", "true");
    await user.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    await user.click(composer);
    expect(composer).not.toHaveFocus();
  });

  it("coalesces overlapping state refreshes into exactly one trailing reconciliation", async () => {
    const activeStateRequest = deferred<ControlStateResponse>();
    const trailingStateRequest = deferred<ControlStateResponse>();
    mocks.getState
      .mockReturnValueOnce(activeStateRequest.promise)
      .mockReturnValueOnce(trailingStateRequest.promise);
    render(<App />);

    act(() => {
      latestSource().emit("state_changed");
      latestSource().emit("state_changed");
    });
    expect(mocks.getState).toHaveBeenCalledOnce();

    await settle(activeStateRequest, state("release-stale"));
    await waitFor(() => expect(mocks.getState).toHaveBeenCalledTimes(2));
    await settle(trailingStateRequest, state("release-fresh"));
    expect(mocks.getState).toHaveBeenCalledTimes(2);
    expect(screen.getByTitle("The shared generated website")).toHaveAttribute(
      "src",
      "https://site.example/live?theme=dark&release=release-fresh",
    );
  });

  it("gates history until config loads while SSE continues reconciling state", async () => {
    const configRequest = deferred<ControlConfigResponse>();
    const activeStateRequest = deferred<ControlStateResponse>();
    const trailingStateRequest = deferred<ControlStateResponse>();
    mocks.getConfig.mockReturnValueOnce(configRequest.promise);
    mocks.getState
      .mockReturnValueOnce(activeStateRequest.promise)
      .mockReturnValueOnce(trailingStateRequest.promise);
    render(<App />);

    act(() => {
      latestSource().emit("state_changed");
      latestSource().emit("state_changed");
    });
    expect(mocks.getState).toHaveBeenCalledOnce();
    expect(mocks.getHistory).not.toHaveBeenCalled();

    await settle(activeStateRequest, state("release-stale"));
    await waitFor(() => expect(mocks.getState).toHaveBeenCalledTimes(2));
    expect(mocks.getHistory).not.toHaveBeenCalled();

    await settle(configRequest, config());
    await waitFor(() => expect(mocks.getHistory).toHaveBeenCalledOnce());
    await settle(trailingStateRequest, state("release-two"));

    const finalStateRequest = deferred<ControlStateResponse>();
    mocks.getState.mockReturnValueOnce(finalStateRequest.promise);
    await emitStateChanged();
    expect(mocks.getState).toHaveBeenCalledTimes(3);
    expect(mocks.getHistory).toHaveBeenCalledTimes(2);
    await settle(finalStateRequest, state("release-three"));
    expect(screen.getByTitle("The shared generated website")).toHaveAttribute(
      "src",
      "https://site.example/live?theme=dark&release=release-three",
    );
  });

  it("reconciles live state and history when SSE reconnects", async () => {
    render(<App />);
    const source = latestSource();
    await connect(source);
    await screen.findByText("Ready");
    await waitFor(() => expect(mocks.getHistory).toHaveBeenCalledOnce());

    act(() => source.fail());
    expect(screen.getByText("Reconnecting")).toBeInTheDocument();
    currentState = state("release-live-2");
    currentHistory = history("release-live-2");
    await connect(source);

    await waitFor(() => expect(screen.getByTitle("The shared generated website"))
      .toHaveAttribute(
        "src",
        "https://site.example/live?theme=dark&release=release-live-2",
      ));
    expect(screen.getByText("Ready")).toBeInTheDocument();
    expect(mocks.getHistory).toHaveBeenCalledTimes(2);
  });

  it("aborts stale StrictMode requests and applies only active replacement results", async () => {
    const firstConfig = deferred<ControlConfigResponse>();
    const replacementConfig = deferred<ControlConfigResponse>();
    const firstState = deferred<ControlStateResponse>();
    const replacementState = deferred<ControlStateResponse>();
    const trailingState = deferred<ControlStateResponse>();
    mocks.getConfig
      .mockReturnValueOnce(firstConfig.promise)
      .mockReturnValueOnce(replacementConfig.promise);
    mocks.getState
      .mockReturnValueOnce(firstState.promise)
      .mockReturnValueOnce(replacementState.promise)
      .mockReturnValueOnce(trailingState.promise);
    render(<StrictMode><App /></StrictMode>);

    expect(FakeEventSource.instances).toHaveLength(2);
    expect(FakeEventSource.instances[0]?.closed).toBe(true);
    expect(FakeEventSource.instances[1]?.closed).toBe(false);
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
    await settle(firstState, state("release-stale"));
    expect(screen.getByTitle("The shared generated website")).not.toHaveAttribute("src");

    await emitStateChanged(FakeEventSource.instances[1]);
    expect(mocks.getState).toHaveBeenCalledTimes(2);

    await settle(replacementConfig, config("https://fresh.example/"));
    await settle(replacementState, state("release-replacement"));
    await waitFor(() => expect(mocks.getState).toHaveBeenCalledTimes(3));
    await settle(trailingState, state("release-fresh"));
    await waitFor(() => expect(screen.getByTitle("The shared generated website"))
      .toHaveAttribute("src", "https://fresh.example/?release=release-fresh"));
  });

  it("aborts active requests, drops dirty work, and triggers no late collaborators", async () => {
    const configRequest = deferred<ControlConfigResponse>();
    const stateRequest = deferred<ControlStateResponse>();
    mocks.getConfig.mockReturnValueOnce(configRequest.promise);
    mocks.getState.mockReturnValueOnce(stateRequest.promise);
    const { unmount } = render(<App />);
    const configSignal = mocks.getConfig.mock.calls[0]?.[0] as AbortSignal;
    const stateSignal = mocks.getState.mock.calls[0]?.[0] as AbortSignal;

    act(() => latestSource().emit("state_changed"));
    expect(mocks.getState).toHaveBeenCalledOnce();

    unmount();
    expect(configSignal.aborted).toBe(true);
    expect(stateSignal.aborted).toBe(true);
    await settle(configRequest, config("https://late.example/"));
    await settle(stateRequest, state("release-late"));

    expect(mocks.getState).toHaveBeenCalledOnce();
    expect(mocks.getHistory).not.toHaveBeenCalled();
  });

  it("sets the release query parameter without dropping existing parameters", () => {
    expect(withRelease("https://site.example/?theme=dark", "release-live"))
      .toBe("https://site.example/?theme=dark&release=release-live");
  });
});
