import type { PublicJob } from "../../../src/shared/contracts";
import type { ConnectionState } from "../hooks/useQueueEvents";

export interface QueuePresentation {
  dot: "offline" | "building" | "ready";
  label: string;
  activity: string;
}

function shortPrompt(prompt: string, maximum = 74): string {
  return prompt.length > maximum ? `${prompt.slice(0, maximum - 1)}…` : prompt;
}

export function queuePresentation(
  jobs: PublicJob[],
  connection: ConnectionState,
): QueuePresentation {
  if (connection === "reconnecting") {
    return {
      dot: "offline",
      label: "Reconnecting",
      activity: "Waiting for the shared queue.",
    };
  }
  if (connection === "connecting") {
    return {
      dot: "offline",
      label: "Connecting",
      activity: "Loading the shared queue.",
    };
  }
  const running = jobs.find((job) => job.status === "running");
  const queued = jobs.filter((job) => job.status === "queued");
  if (running) {
    return {
      dot: "building",
      label: queued.length ? `Building · ${queued.length} queued` : "Building",
      activity: `Now building: ${shortPrompt(running.prompt)}`,
    };
  }
  if (queued.length) {
    return {
      dot: "building",
      label: `${queued.length} queued`,
      activity: "The next change is about to begin.",
    };
  }
  return {
    dot: "ready",
    label: "Ready",
    activity: "Say what should happen next.",
  };
}

export function QueueStatus(props: {
  jobs: PublicJob[];
  connection: ConnectionState;
}) {
  const presentation = queuePresentation(props.jobs, props.connection);
  return (
    <>
      <span
        className="status-dot"
        id="status-dot"
        data-state={presentation.dot}
        aria-hidden="true"
      />
      <span id="queue-label">{presentation.label}</span>
    </>
  );
}
