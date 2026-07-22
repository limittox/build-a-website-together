import { useCallback, useEffect, useRef, useState } from "react";
import type {
  ControlConfigResponse,
  ControlStateResponse,
} from "../../src/shared/contracts";
import { errorMessage, getConfig, getState } from "./api/control-api";
import { AppHeader } from "./components/AppHeader";
import { GeneratedSiteFrame } from "./components/GeneratedSiteFrame";
import { PromptComposer } from "./components/PromptComposer";
import { queuePresentation } from "./components/QueueStatus";
import { useQueueEvents } from "./hooks/useQueueEvents";

export function withRelease(base: string, releaseId: string): string {
  const url = new URL(base);
  url.searchParams.set("release", releaseId);
  return url.toString();
}

export function App() {
  const [config, setConfig] = useState<ControlConfigResponse>();
  const [state, setState] = useState<ControlStateResponse>();
  const [configError, setConfigError] = useState<string>();
  const [stateError, setStateError] = useState<string>();
  const stateRequest = useRef<Promise<void> | undefined>(undefined);
  const stateController = useRef<AbortController | undefined>(undefined);
  const historyToggle = useRef<HTMLButtonElement>(null);
  const promptInputRef = useRef<HTMLTextAreaElement>(null);

  const refreshState = useCallback(() => {
    if (stateRequest.current && !stateController.current?.signal.aborted) {
      return stateRequest.current;
    }
    const controller = new AbortController();
    stateController.current = controller;
    const request = getState(controller.signal)
      .then((next) => {
        if (controller.signal.aborted) return;
        setState(next);
        setStateError(undefined);
      })
      .catch((error: unknown) => {
        if (!controller.signal.aborted) {
          setStateError(errorMessage(error, "Could not load the shared queue."));
        }
      })
      .finally(() => {
        if (stateRequest.current === request) stateRequest.current = undefined;
      });
    stateRequest.current = request;
    return request;
  }, []);

  const connection = useQueueEvents(refreshState);

  useEffect(() => {
    const configController = new AbortController();
    void getConfig(configController.signal)
      .then((next) => {
        if (configController.signal.aborted) return;
        setConfig(next);
        setConfigError(undefined);
      })
      .catch((error: unknown) => {
        if (!configController.signal.aborted) {
          setConfigError(errorMessage(error, "Could not load the control configuration."));
        }
      });
    void refreshState();

    return () => {
      configController.abort();
      stateController.current?.abort();
    };
  }, [refreshState]);

  const jobs = state?.jobs ?? [];
  const liveUrl = config && state
    ? withRelease(config.publicSiteUrl, state.currentReleaseId)
    : undefined;
  const queueActivity = queuePresentation(jobs, connection).activity;

  return (
    <>
      <GeneratedSiteFrame {...(liveUrl ? { src: liveUrl } : {})} />
      <main className="control-layer" aria-label="Build a Website Together">
        <AppHeader
          historyOpen={false}
          historyEnabled={false}
          onHistoryToggle={() => undefined}
          toggleRef={historyToggle}
          jobs={jobs}
          connection={connection}
        />
        <div className="sr-only" aria-live="polite">
          <p>{queueActivity}</p>
          {configError ? <p role="status">Configuration error: {configError}</p> : null}
          {stateError ? <p role="status">Queue error: {stateError}</p> : null}
        </div>
        <div className="bottom-controls">
          {config ? (
            <PromptComposer
              ref={promptInputRef}
              maxPromptLength={config.maxPromptLength}
              activity={queueActivity}
              previewing={false}
              onAccepted={() => { void refreshState(); }}
            />
          ) : null}
        </div>
      </main>
    </>
  );
}
