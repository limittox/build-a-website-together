import { useCallback, useEffect, useRef, useState } from "react";
import type {
  ControlConfigResponse,
  ControlStateResponse,
} from "../../src/shared/contracts";
import { errorMessage, getConfig, getState } from "./api/control-api";
import { AppHeader } from "./components/AppHeader";
import { GenerationPanel } from "./components/GenerationPanel";
import { GeneratedSiteFrame } from "./components/GeneratedSiteFrame";
import { PreviewBanner } from "./components/PreviewBanner";
import { PromptComposer } from "./components/PromptComposer";
import { queuePresentation } from "./components/QueueStatus";
import { useGenerationHistory } from "./hooks/useGenerationHistory";
import { usePreviewSelection } from "./hooks/usePreviewSelection";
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
  const [historyOpen, setHistoryOpen] = useState(false);
  const stateRequest = useRef<Promise<void> | undefined>(undefined);
  const stateController = useRef<AbortController | undefined>(undefined);
  const historyToggle = useRef<HTMLButtonElement>(null);
  const historyClose = useRef<HTMLButtonElement>(null);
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

  const history = useGenerationHistory(Boolean(config));
  const { selected, select, clear } = usePreviewSelection(history.data?.items ?? []);
  const refreshAll = useCallback(() => {
    void refreshState();
    if (config) void history.refresh();
  }, [config, history.refresh, refreshState]);
  const connection = useQueueEvents(refreshAll);

  const closeHistory = useCallback((reason: "button" | "escape") => {
    setHistoryOpen(false);
    if (reason === "escape") historyToggle.current?.focus();
  }, []);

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
  const frameUrl = selected && history.data
    ? withRelease(history.data.historySiteUrl, selected.releaseId)
    : config && state
      ? withRelease(config.publicSiteUrl, state.currentReleaseId)
      : undefined;
  const queueActivity = queuePresentation(jobs, connection).activity;

  const backToLive = useCallback(() => {
    clear();
    requestAnimationFrame(() => promptInputRef.current?.focus());
  }, [clear]);

  return (
    <>
      <GeneratedSiteFrame {...(frameUrl ? { src: frameUrl } : {})} />
      <main className="control-layer" aria-label="Build a Website Together">
        <AppHeader
          historyOpen={historyOpen}
          historyEnabled={Boolean(config)}
          onHistoryToggle={() => setHistoryOpen((open) => !open)}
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
          {selected ? (
            <PreviewBanner item={selected} onBackToLive={backToLive} />
          ) : null}
          {config ? (
            <PromptComposer
              ref={promptInputRef}
              maxPromptLength={config.maxPromptLength}
              activity={queueActivity}
              previewing={Boolean(selected)}
              onAccepted={() => { void refreshState(); }}
            />
          ) : null}
        </div>
        <GenerationPanel
          open={historyOpen}
          items={history.data?.items ?? []}
          loading={history.loading}
          closeButtonRef={historyClose}
          onClose={closeHistory}
          onSelect={(item) => {
            setHistoryOpen(false);
            select(item);
          }}
          {...(selected ? { selectedReleaseId: selected.releaseId } : {})}
          {...(history.error !== undefined ? { error: history.error } : {})}
        />
      </main>
    </>
  );
}
