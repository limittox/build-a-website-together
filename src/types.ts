import type { PublicJob } from "./shared/contracts.js";

export type {
  JobStatus,
  ReleaseHistoryItem,
  ReleaseHistoryResponse,
  StateChangedEvent,
} from "./shared/contracts.js";

export interface Job extends PublicJob {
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
