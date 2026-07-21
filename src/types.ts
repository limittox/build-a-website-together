export type JobStatus =
  | "queued"
  | "running"
  | "published"
  | "published_error";

export interface Job {
  id: string;
  prompt: string;
  status: JobStatus;
  createdAt: string;
  startedAt?: string;
  finishedAt?: string;
  model?: string;
  releaseId?: string;
  summary?: string;
  buildLog?: string;
}

export interface PersistedState {
  version: 1;
  currentReleaseId: string;
  lastBuildError?: string;
  jobs: Job[];
}

export interface AgentContext {
  previousBuildError?: string;
}

export interface AgentResult {
  summary: string;
  model: string;
}

export interface Agent {
  edit(
    workspace: string,
    prompt: string,
    context: AgentContext,
  ): Promise<AgentResult>;
}

export interface BuildResult {
  ok: boolean;
  log: string;
  outputDirectory?: string;
}

export interface PublishResult {
  releaseId: string;
  publishedError: boolean;
}

export interface StateChangedEvent {
  type: "state_changed";
}

export interface ReleaseHistoryItem {
  jobId: string;
  releaseId: string;
  prompt: string;
  status: "published" | "published_error";
  publishedAt: string;
  available: boolean;
  current: boolean;
}

export interface ReleaseHistoryResponse {
  currentReleaseId: string;
  historySiteUrl: string;
  items: ReleaseHistoryItem[];
}
