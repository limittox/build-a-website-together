import type { RefObject } from "react";
import type { PublicJob } from "../../../src/shared/contracts";
import type { ConnectionState } from "../hooks/useQueueEvents";
import { QueueStatus, type QueueAvailability } from "./QueueStatus";

export interface AppHeaderProps {
  historyOpen: boolean;
  historyEnabled: boolean;
  onHistoryToggle: () => void;
  toggleRef: RefObject<HTMLButtonElement | null>;
  jobs: PublicJob[];
  connection: ConnectionState;
  queueAvailability: QueueAvailability;
}

export function AppHeader(props: AppHeaderProps) {
  return (
    <header className="topbar">
      <div className="brand" aria-label="Build a Website Together">
        <span className="brand-dot" aria-hidden="true" />
        <span>Build together</span>
      </div>

      <button
        ref={props.toggleRef}
        className="queue-pill"
        id="history-toggle"
        type="button"
        aria-controls="generation-archive"
        aria-expanded={props.historyOpen}
        disabled={!props.historyEnabled}
        onClick={props.onHistoryToggle}
      >
        <QueueStatus
          jobs={props.jobs}
          connection={props.connection}
          availability={props.queueAvailability}
        />
        {" "}
        <span className="pill-divider" aria-hidden="true" />
        <span>Archive</span>
      </button>
    </header>
  );
}
