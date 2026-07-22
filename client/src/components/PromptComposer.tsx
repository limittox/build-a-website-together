import {
  forwardRef,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
} from "react";
import { errorMessage, submitPrompt } from "../api/control-api";

export interface PromptComposerProps {
  maxPromptLength: number;
  activity: string;
  previewing: boolean;
  onAccepted: () => void;
}

const defaultMessage = "Every build goes live automatically.";
const previewMessage = "Return to live before prompting a new change.";

function capCodePoints(value: string, maximum: number): string {
  const points = Array.from(value);
  return points.length <= maximum ? value : points.slice(0, maximum).join("");
}

export const PromptComposer = forwardRef<HTMLTextAreaElement, PromptComposerProps>(
  function PromptComposer({ maxPromptLength, activity, previewing, onAccepted }, forwardedRef) {
    const [draft, setDraft] = useState("");
    const [message, setMessage] = useState(defaultMessage);
    const [submitting, setSubmitting] = useState(false);
    const formRef = useRef<HTMLFormElement>(null);
    const inputRef = useRef<HTMLTextAreaElement>(null);
    const submissionController = useRef<AbortController | undefined>(undefined);
    const wasPreviewing = useRef(previewing);

    useImperativeHandle(forwardedRef, () => inputRef.current as HTMLTextAreaElement);

    useEffect(() => {
      const input = inputRef.current;
      if (!input) return;
      input.style.height = "auto";
      input.style.height = `${Math.min(input.scrollHeight, 160)}px`;
    }, [draft]);

    useEffect(() => () => {
      submissionController.current?.abort();
    }, []);

    useEffect(() => {
      if (!previewing && wasPreviewing.current) setMessage(defaultMessage);
      wasPreviewing.current = previewing;
    }, [previewing]);

    async function handleSubmit(event: React.FormEvent<HTMLFormElement>): Promise<void> {
      event.preventDefault();
      const prompt = draft.trim();
      if (!prompt || submitting || previewing || submissionController.current) return;
      const submittedDraft = draft;
      const controller = new AbortController();
      submissionController.current = controller;
      setSubmitting(true);
      setMessage("Adding your change to the shared queue\u2026");
      try {
        const result = await submitPrompt(prompt, controller.signal);
        if (controller.signal.aborted) return;
        setDraft((currentDraft) => (
          currentDraft === submittedDraft ? "" : currentDraft
        ));
        setMessage(result.queuePosition > 1
          ? `Queued in position ${result.queuePosition}. It will publish automatically.`
          : "Your build is next and will publish automatically.");
        onAccepted();
        inputRef.current?.focus();
      } catch (error) {
        if (!controller.signal.aborted) setMessage(errorMessage(error));
      } finally {
        if (submissionController.current === controller) {
          submissionController.current = undefined;
        }
        if (!controller.signal.aborted) setSubmitting(false);
      }
    }

    return (
      <form ref={formRef} className="composer" id="prompt-form" onSubmit={handleSubmit}>
        <div className="composer-context">
          <span className="context-label">Change this website</span>
          <span className="context-status" id="active-status">{activity}</span>
        </div>
        <div className="composer-row">
          <label className="sr-only" htmlFor="prompt-input">Describe the next change</label>
          <textarea
            ref={inputRef}
            id="prompt-input"
            name="prompt"
            rows={1}
            placeholder={"Turn this into a drawable canvas\u2026"}
            autoComplete="off"
            required
            disabled={previewing}
            value={draft}
            onChange={(event) => setDraft(capCodePoints(
              event.target.value,
              maxPromptLength,
            ))}
            onKeyDown={(event) => {
              if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
                event.preventDefault();
                formRef.current?.requestSubmit();
              }
            }}
          />
          <button
            className="submit-button"
            id="submit-button"
            type="submit"
            aria-label="Build it"
            disabled={submitting || previewing}
          >
            <span>Build it</span>
            <span className="submit-arrow" aria-hidden="true">{"\u2197"}</span>
          </button>
        </div>
        <div className="composer-meta">
          <span id="form-message" role="status" aria-live="polite">
            {previewing ? previewMessage : message}
          </span>
          <span className="shortcut"><kbd>{"\u2318"}</kbd><kbd>{"\u21b5"}</kbd></span>
        </div>
      </form>
    );
  },
);
