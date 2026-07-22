import { useEffect, useLayoutEffect, useRef, type RefObject } from "react";
import type { ReleaseHistoryItem } from "../../../src/shared/contracts";
import { GenerationRow } from "./GenerationRow";

interface Props {
  open: boolean;
  items: ReleaseHistoryItem[];
  error?: string;
  loading: boolean;
  selectedReleaseId?: string;
  closeButtonRef: RefObject<HTMLButtonElement | null>;
  onClose: (reason: "button" | "escape") => void;
  onSelect: (item: ReleaseHistoryItem) => void;
}

export function GenerationPanel(props: Props) {
  const list = useRef<HTMLDivElement>(null);
  const wasOpen = useRef(false);
  const focusedRow = useRef<{ releaseId: string; index: number } | undefined>(undefined);

  useEffect(() => {
    if (props.open && !wasOpen.current) props.closeButtonRef.current?.focus();
    wasOpen.current = props.open;
  }, [props.closeButtonRef, props.open]);

  useEffect(() => {
    if (!props.open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") props.onClose("escape");
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [props.onClose, props.open]);

  useLayoutEffect(() => {
    const previous = focusedRow.current;
    const container = list.current;
    if (!props.open || !previous || !container) return;
    const activeElement = document.activeElement;
    const children = Array.from(container.children);
    const buttons = Array.from(
      container.querySelectorAll<HTMLButtonElement>("button[data-release-id]"),
    );
    const same = buttons.find(
      (button) => button.dataset.releaseId === previous.releaseId,
    );
    if (activeElement === document.body && same) {
      focusedRow.current = undefined;
      return;
    }
    if (
      activeElement &&
      activeElement !== document.body &&
      !container.contains(activeElement)
    ) {
      focusedRow.current = undefined;
      return;
    }
    if (same) {
      same.focus();
      return;
    }
    const indexed = buttons.map((button) => ({
      button,
      index: children.indexOf(button),
    }));
    const target = indexed.find((candidate) => candidate.index >= previous.index)
      ?? [...indexed].reverse().find((candidate) => candidate.index < previous.index);
    (target?.button ?? props.closeButtonRef.current)?.focus();
  }, [props.closeButtonRef, props.items, props.open]);

  const emptyMessage = props.loading
    ? "Loading generations…"
    : props.error ?? "Published generations will appear here.";

  return (
    <aside
      className={`history-panel${props.open ? " is-open" : ""}`}
      aria-hidden={!props.open}
      aria-label="Saved generations"
    >
      <div className="history-header">
        <div>
          <p className="panel-kicker">The shared timeline</p>
          <h2>Generations</h2>
        </div>
        <button
          ref={props.closeButtonRef}
          className="close-button"
          type="button"
          aria-label="Close history"
          onClick={() => props.onClose("button")}
        >
          ×
        </button>
      </div>
      <div
        className="history-list"
        ref={list}
        onBlur={(event) => {
          const next = event.relatedTarget;
          if (
            next &&
            next !== document.body &&
            !event.currentTarget.contains(next)
          ) {
            focusedRow.current = undefined;
          }
        }}
      >
        {props.items.map((item, index) => (
          <GenerationRow
            key={item.releaseId}
            item={item}
            selected={props.selectedReleaseId === item.releaseId}
            onSelect={props.onSelect}
            onFocus={() => {
              focusedRow.current = { releaseId: item.releaseId, index };
            }}
          />
        ))}
      </div>
      {props.items.length === 0 ? (
        <p className="history-empty">{emptyMessage}</p>
      ) : props.error ? (
        <p className="history-empty">{props.error}</p>
      ) : null}
    </aside>
  );
}
