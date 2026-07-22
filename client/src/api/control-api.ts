import type {
  ControlConfigResponse,
  ControlStateResponse,
  PromptAcceptedResponse,
  PromptRequest,
  ReleaseHistoryResponse,
} from "../../../src/shared/contracts";

export function errorMessage(
  error: unknown,
  fallback = "The control interface hit an unexpected error.",
): string {
  return error instanceof Error && error.message ? error.message : fallback;
}

async function requestJson<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, init);
  const text = await response.text();
  let payload: unknown;
  try {
    payload = text ? JSON.parse(text) : undefined;
  } catch {
    payload = undefined;
  }

  if (!response.ok) {
    const serverMessage = payload && typeof payload === "object" &&
      "error" in payload && typeof payload.error === "string"
      ? payload.error
      : undefined;
    throw new Error(serverMessage || `Request failed with status ${response.status}.`);
  }
  if (payload === undefined) throw new Error("The server returned an empty response.");
  return payload as T;
}

export function getConfig(signal?: AbortSignal): Promise<ControlConfigResponse> {
  return requestJson("/api/config", { cache: "no-store", signal: signal ?? null });
}

export function getState(signal?: AbortSignal): Promise<ControlStateResponse> {
  return requestJson("/api/state", { cache: "no-store", signal: signal ?? null });
}

export function getHistory(signal?: AbortSignal): Promise<ReleaseHistoryResponse> {
  return requestJson("/api/history", { cache: "no-store", signal: signal ?? null });
}

export function submitPrompt(
  prompt: string,
  signal?: AbortSignal,
): Promise<PromptAcceptedResponse> {
  const promptRequest = { prompt } satisfies PromptRequest;
  return requestJson("/api/prompts", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(promptRequest),
    signal: signal ?? null,
  });
}
