import { act, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useQueueEvents } from "./useQueueEvents";

class FakeEventSource {
  static instances: FakeEventSource[] = [];

  readonly url: string;
  onopen: ((event: Event) => void) | null = null;
  onerror: ((event: Event) => void) | null = null;
  readonly close = vi.fn();
  readonly addEventListener = vi.fn((type: string, listener: EventListener) => {
    this.listeners.set(type, listener);
  });
  readonly removeEventListener = vi.fn((type: string, listener: EventListener) => {
    if (this.listeners.get(type) === listener) this.listeners.delete(type);
  });
  private readonly listeners = new Map<string, EventListener>();

  constructor(url: string | URL) {
    this.url = url.toString();
    FakeEventSource.instances.push(this);
  }

  emit(type: string) {
    this.listeners.get(type)?.(new Event(type));
  }
}

function Harness({ onStateChanged }: { onStateChanged: () => void }) {
  const connection = useQueueEvents(onStateChanged);
  return <span data-testid="connection">{connection}</span>;
}

describe("useQueueEvents", () => {
  beforeEach(() => {
    FakeEventSource.instances = [];
    vi.stubGlobal("EventSource", FakeEventSource);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("refreshes on connection and events, then closes on cleanup", () => {
    const onStateChanged = vi.fn();
    const { unmount } = render(<Harness onStateChanged={onStateChanged} />);
    const fakeSource = FakeEventSource.instances[0];
    if (!fakeSource) throw new Error("EventSource was not created.");

    expect(fakeSource.url).toBe("/api/events");
    expect(screen.getByTestId("connection")).toHaveTextContent("connecting");
    act(() => fakeSource.onopen?.(new Event("open")));
    expect(screen.getByTestId("connection")).toHaveTextContent("connected");
    expect(onStateChanged).toHaveBeenCalledTimes(1);
    act(() => fakeSource.emit("state_changed"));
    expect(onStateChanged).toHaveBeenCalledTimes(2);
    act(() => fakeSource.onerror?.(new Event("error")));
    expect(screen.getByTestId("connection")).toHaveTextContent("reconnecting");

    unmount();
    expect(fakeSource.removeEventListener).toHaveBeenCalledOnce();
    expect(fakeSource.close).toHaveBeenCalledOnce();
    fakeSource.emit("state_changed");
    expect(onStateChanged).toHaveBeenCalledTimes(2);
  });
});
