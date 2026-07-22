import { useEffect, useRef, useState } from "react";

export type ConnectionState = "connecting" | "connected" | "reconnecting";

export function useQueueEvents(onStateChanged: () => void): ConnectionState {
  const callback = useRef(onStateChanged);
  const [connection, setConnection] = useState<ConnectionState>("connecting");
  callback.current = onStateChanged;

  useEffect(() => {
    let active = true;
    const source = new EventSource("/api/events");
    const refresh = () => {
      if (active) callback.current();
    };
    source.addEventListener("state_changed", refresh);
    source.onopen = () => {
      if (!active) return;
      setConnection("connected");
      refresh();
    };
    source.onerror = () => {
      if (active) setConnection("reconnecting");
    };
    return () => {
      active = false;
      source.removeEventListener("state_changed", refresh);
      source.onopen = null;
      source.onerror = null;
      source.close();
    };
  }, []);

  return connection;
}
