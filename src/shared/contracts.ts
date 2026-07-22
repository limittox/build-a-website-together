export type JobStatus = "queued" | "running" | "published" | "published_error";

export interface PublicJob {
  id: string;
  prompt: string;
  status: JobStatus;
  createdAt: string;
  startedAt?: string;
  finishedAt?: string;
  model?: string;
  releaseId?: string;
  summary?: string;
}

export interface ControlConfigResponse {
  publicSiteUrl: string;
  maxPromptLength: number;
  rateLimitMax: number;
  rateLimitWindowMs: number;
}

export interface ControlStateResponse {
  version: 1;
  currentReleaseId: string;
  currentReleaseRevision: number;
  lastBuildError?: string;
  jobs: PublicJob[];
}

export const MAX_DURABLE_PROMPT_CODE_POINTS = 8_000;

export const GENERATION_CATEGORIES = [
  "game",
  "tool",
  "art",
  "website",
  "experiment",
] as const;

export type GenerationCategory = typeof GENERATION_CATEGORIES[number];

export interface GenerationMetadata {
  title: string;
  category: GenerationCategory;
}

export type ThumbnailState = "pending" | "ready" | "failed" | "unavailable";

export interface ReleaseHistoryItem {
  jobId: string;
  releaseId: string;
  prompt: string;
  title: string;
  category: GenerationCategory;
  status: "published" | "published_error";
  publishedAt: string;
  available: boolean;
  current: boolean;
  thumbnailState: ThumbnailState;
  thumbnailUrl?: string;
}

export interface ReleaseHistoryResponse {
  currentReleaseId: string;
  currentReleaseRevision: number;
  historySiteUrl: string;
  items: ReleaseHistoryItem[];
}

export interface PromptRequest {
  prompt: string;
}

export interface PromptAcceptedResponse {
  job: PublicJob;
  queuePosition: number;
}

export interface StateChangedEvent {
  type: "state_changed";
}
