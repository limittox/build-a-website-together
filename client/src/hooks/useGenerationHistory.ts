import { useCallback, useEffect, useRef, useState } from "react";
import type { ReleaseHistoryResponse } from "../../../src/shared/contracts";
import { errorMessage, getHistory } from "../api/control-api";

export interface GenerationHistoryState {
  data: ReleaseHistoryResponse | undefined;
  error: string | undefined;
  loading: boolean;
  refresh: () => Promise<void>;
}

export function useGenerationHistory(enabled: boolean): GenerationHistoryState {
  const [data, setData] = useState<ReleaseHistoryResponse>();
  const [error, setError] = useState<string>();
  const [loading, setLoading] = useState(false);
  const inFlight = useRef<Promise<void> | undefined>(undefined);
  const controller = useRef<AbortController | undefined>(undefined);
  const dirty = useRef(false);
  const mounted = useRef(false);

  const refresh = useCallback(function refresh(): Promise<void> {
    if (inFlight.current && !controller.current?.signal.aborted) {
      dirty.current = true;
      return inFlight.current;
    }
    const nextController = new AbortController();
    controller.current = nextController;
    setLoading(true);
    const request = getHistory(nextController.signal)
      .then((next) => {
        if (nextController.signal.aborted || !mounted.current) return;
        setData(next);
        setError(undefined);
      })
      .catch((cause: unknown) => {
        if (!nextController.signal.aborted && mounted.current) {
          setError(errorMessage(cause, "History is temporarily unavailable."));
        }
      })
      .finally(() => {
        if (inFlight.current !== request) return;
        inFlight.current = undefined;
        if (controller.current === nextController && mounted.current) {
          if (dirty.current && !nextController.signal.aborted) {
            dirty.current = false;
            void refresh();
          } else {
            setLoading(false);
          }
        }
      });
    inFlight.current = request;
    return request;
  }, []);

  useEffect(() => {
    mounted.current = true;
    if (enabled) void refresh();
    return () => {
      mounted.current = false;
      dirty.current = false;
      controller.current?.abort();
    };
  }, [enabled, refresh]);

  return { data, error, loading, refresh };
}
