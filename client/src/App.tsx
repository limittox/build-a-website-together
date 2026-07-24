import { useCallback, useEffect, useRef, useState } from "react";
import type {
  ControlConfigResponse,
  ControlStateResponse,
} from "../../src/shared/contracts";
import { errorMessage, getConfig, getState } from "./api/control-api";
import { AppHeader } from "./components/AppHeader";
import { GenerationWorkspace } from "./components/generations/GenerationWorkspace";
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
  const [previewFocusRequest, setPreviewFocusRequest] = useState(0);
  const stateRequest = useRef<Promise<void> | undefined>(undefined);
  const stateController = useRef<AbortController | undefined>(undefined);
  const stateDirty = useRef(false);
  const mounted = useRef(false);
  const historyToggle = useRef<HTMLButtonElement>(null);
  const promptInputRef = useRef<HTMLTextAreaElement>(null);
  const restoreHistoryToggleFocus = useRef(false);

  const refreshState = useCallback(function refreshState(): Promise<void> {
    if (stateRequest.current && !stateController.current?.signal.aborted) {
      stateDirty.current = true;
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
        if (stateRequest.current !== request) return;
        stateRequest.current = undefined;
        if (stateDirty.current && mounted.current && !controller.signal.aborted) {
          stateDirty.current = false;
          void refreshState();
        }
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

  const closeHistory = useCallback((_reason: "button" | "escape") => {
    restoreHistoryToggleFocus.current = true;
    setHistoryOpen(false);
  }, []);

  useEffect(() => {
    if (!historyOpen && restoreHistoryToggleFocus.current) {
      historyToggle.current?.focus();
      restoreHistoryToggleFocus.current = false;
    }
  }, [historyOpen]);

  useEffect(() => {
    mounted.current = true;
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
      mounted.current = false;
      stateDirty.current = false;
      configController.abort();
      stateController.current?.abort();
    };
  }, [refreshState]);

  const jobs = state?.jobs ?? [];
  const liveReleaseId = history.data && (
    !state ||
    history.data.currentReleaseRevision > state.currentReleaseRevision
  )
    ? history.data.currentReleaseId
    : state?.currentReleaseId;
  const frameUrl = selected && history.data
    ? withRelease(history.data.historySiteUrl, selected.releaseId)
    : config && liveReleaseId
      ? withRelease(config.publicSiteUrl, liveReleaseId)
      : undefined;
  const queueAvailability = stateError
    ? "error"
    : state
      ? "ready"
      : "loading";
  const queueActivity = queuePresentation(
    jobs,
    connection,
    queueAvailability,
  ).activity;

  const backToLive = useCallback(() => {
    clear();
    requestAnimationFrame(() => promptInputRef.current?.focus());
  }, [clear]);

  return (
    <>
      <GeneratedSiteFrame inert={historyOpen} {...(frameUrl ? { src: frameUrl } : {})} />
      <main className="control-layer" aria-label="Build a Website Together">
        <div
          className="control-interface"
          {...(historyOpen ? { "aria-hidden": true, inert: true } : {})}
          onPointerDownCapture={historyOpen ? (event) => {
            event.preventDefault();
            event.stopPropagation();
          } : undefined}
          onClickCapture={historyOpen ? (event) => {
            event.preventDefault();
            event.stopPropagation();
          } : undefined}
        >
        <AppHeader
          historyOpen={historyOpen}
          historyEnabled={Boolean(config)}
          onHistoryToggle={() => setHistoryOpen((open) => !open)}
          toggleRef={historyToggle}
          jobs={jobs}
          connection={connection}
          queueAvailability={queueAvailability}
        />
        <div className="sr-only" aria-live="polite">
          <p>{queueActivity}</p>
        </div>
        <section className="control-notices" aria-label="Control interface status">
          {!config && !configError ? (
            <p className="control-notice" data-kind="loading" role="status">
              Loading control configuration…
            </p>
          ) : null}
          {configError ? (
            <p className="control-notice" data-kind="error" role="alert">
              <strong>Control configuration unavailable.</strong>
              <span>{configError} Reload this page to try again.</span>
            </p>
          ) : null}
          {!state && !stateError ? (
            <p className="control-notice" data-kind="loading" role="status">
              Loading the shared queue…
            </p>
          ) : null}
          {stateError ? (
            <p className="control-notice" data-kind="error" role="alert">
              <strong>Shared queue temporarily unavailable.</strong>
              <span>
                {stateError}
                {config ? " You can still submit a prompt while it reconnects." : ""}
              </span>
            </p>
          ) : null}
        </section>
        <div className="bottom-controls">
          {selected ? (
            <PreviewBanner
              item={selected}
              focusRequest={previewFocusRequest}
              onBackToLive={backToLive}
            />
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
        </div>
        {historyOpen ? <div className="generation-archive-backdrop" aria-hidden="true" /> : null}
        <GenerationWorkspace
          open={historyOpen}
          jobs={jobs}
          items={history.data?.items ?? []}
          loading={history.loading}
          onClose={closeHistory}
          onView={(item) => {
            setHistoryOpen(false);
            select(item);
            setPreviewFocusRequest((request) => request + 1);
          }}
          {...(selected ? { previewReleaseId: selected.releaseId } : {})}
          {...(history.error !== undefined ? { error: history.error } : {})}
        />
      </main>
    </>
  );
}
