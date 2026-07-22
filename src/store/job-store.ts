import { randomUUID } from "node:crypto";
import { readFile, rename, writeFile } from "node:fs/promises";
import type { Job, JobPublication, PersistedState } from "../types.js";

const MAX_BUILD_LOG_CHARACTERS = 20_000;

interface LegacyPersistedState {
  version: 1;
  currentReleaseId: string;
  lastBuildError?: string;
  jobs: Job[];
}

function assertState(
  value: unknown,
): asserts value is PersistedState | LegacyPersistedState {
  if (
    typeof value !== "object" ||
    value === null ||
    !("version" in value) ||
    (value.version !== 1 && value.version !== 2) ||
    !("currentReleaseId" in value) ||
    typeof value.currentReleaseId !== "string" ||
    !("jobs" in value) ||
    !Array.isArray(value.jobs)
  ) {
    throw new Error("The durable job store is not a supported state file.");
  }

  if (
    value.version === 2 &&
    (!("currentReleaseRevision" in value) ||
      !Number.isSafeInteger(value.currentReleaseRevision) ||
      (value.currentReleaseRevision as number) < 0)
  ) {
    throw new Error("The durable job store has an invalid release revision.");
  }
}

function legacyReleaseRevision(state: LegacyPersistedState): number {
  if (state.currentReleaseId === "initial") return 0;

  const currentIndex = state.jobs.findLastIndex(
    (job) => job.releaseId === state.currentReleaseId,
  );
  if (currentIndex >= 0) return currentIndex + 1;

  const interruptedIndex = state.jobs.findLastIndex(
    (job) => state.currentReleaseId.startsWith(`${job.id}-`),
  );
  if (interruptedIndex >= 0) return interruptedIndex + 1;

  const lastPublishedIndex = state.jobs.findLastIndex(
    (job) => typeof job.releaseId === "string",
  );
  return Math.max(1, lastPublishedIndex + 2);
}

function migrateState(
  state: PersistedState | LegacyPersistedState,
): { state: PersistedState; migrated: boolean } {
  if (state.version === 2) return { state, migrated: false };
  return {
    state: {
      ...state,
      version: 2,
      currentReleaseRevision: legacyReleaseRevision(state),
    },
    migrated: true,
  };
}

function boundedPatch(patch: Partial<Omit<Job, "id">>): Partial<Omit<Job, "id">> {
  if (patch.buildLog === undefined) return patch;
  return {
    ...patch,
    buildLog: patch.buildLog.slice(-MAX_BUILD_LOG_CHARACTERS),
  };
}

export class JobStore {
  readonly #stateFile: string;
  #state: PersistedState | undefined;
  #writeChain: Promise<void> = Promise.resolve();

  constructor(stateFile: string) {
    this.#stateFile = stateFile;
  }

  async load(): Promise<void> {
    const parsed: unknown = JSON.parse(await readFile(this.#stateFile, "utf8"));
    assertState(parsed);
    const migrated = migrateState(parsed);
    this.#state = migrated.state;
    if (migrated.migrated) await this.#persist(migrated.state);
  }

  async snapshot(): Promise<PersistedState> {
    await this.#writeChain;
    return structuredClone(this.#getState());
  }

  async enqueue(prompt: string): Promise<Job> {
    return this.#mutate((state) => {
      const job: Job = {
        id: randomUUID(),
        prompt,
        status: "queued",
        createdAt: new Date().toISOString(),
      };
      state.jobs.push(job);
      return structuredClone(job);
    });
  }

  async getJob(id: string): Promise<Job | undefined> {
    await this.#writeChain;
    const job = this.#getState().jobs.find((candidate) => candidate.id === id);
    return job ? structuredClone(job) : undefined;
  }

  async nextQueued(): Promise<Job | undefined> {
    await this.#writeChain;
    const queued = this.#getState().jobs
      .filter((job) => job.status === "queued")
      .sort((left, right) => left.createdAt.localeCompare(right.createdAt));
    const job = queued[0];
    return job ? structuredClone(job) : undefined;
  }

  async queuePosition(id: string): Promise<number | undefined> {
    await this.#writeChain;
    const queued = this.#getState().jobs
      .filter((job) => job.status === "queued")
      .sort((left, right) => left.createdAt.localeCompare(right.createdAt));
    const index = queued.findIndex((job) => job.id === id);
    return index >= 0 ? index + 1 : undefined;
  }

  async updateJob(id: string, patch: Partial<Omit<Job, "id">>): Promise<Job> {
    return this.#mutate((state) => {
      const index = state.jobs.findIndex((job) => job.id === id);
      if (index < 0) throw new Error(`Unknown job: ${id}`);

      const existing = state.jobs[index];
      if (!existing) throw new Error(`Unknown job: ${id}`);
      const updated: Job = { ...existing, ...boundedPatch(patch), id };
      state.jobs[index] = updated;
      return structuredClone(updated);
    });
  }

  async recordPublication(id: string, publication: JobPublication): Promise<Job> {
    return this.#mutate((state) => {
      const index = state.jobs.findIndex((job) => job.id === id);
      if (index < 0) throw new Error(`Unknown job: ${id}`);
      const existing = state.jobs[index];
      if (!existing) throw new Error(`Unknown job: ${id}`);
      if (existing.status !== "running") {
        throw new Error(`Job ${id} is not running and cannot be published.`);
      }
      if (state.jobs.some(
        (job) => job.id !== id && job.releaseId === publication.releaseId,
      )) {
        throw new Error(`Release already belongs to another job: ${publication.releaseId}`);
      }
      if (state.currentReleaseRevision >= Number.MAX_SAFE_INTEGER) {
        throw new Error("The durable release revision cannot be incremented safely.");
      }

      const updated: Job = {
        ...existing,
        status: publication.publishedError ? "published_error" : "published",
        finishedAt: publication.finishedAt,
        releaseId: publication.releaseId,
        summary: publication.summary,
        buildLog: publication.buildLog.slice(-MAX_BUILD_LOG_CHARACTERS),
        ...(publication.model ? { model: publication.model } : {}),
      };
      if (!publication.model) delete updated.model;
      state.jobs[index] = updated;
      state.currentReleaseId = publication.releaseId;
      state.currentReleaseRevision += 1;
      if (!publication.publishedError) {
        delete state.lastBuildError;
      } else {
        state.lastBuildError = publication.buildLog.slice(-MAX_BUILD_LOG_CHARACTERS);
      }
      return structuredClone(updated);
    });
  }

  async recoverInterrupted(): Promise<number> {
    return this.#mutate((state) => {
      let recovered = 0;
      for (const job of state.jobs) {
        if (job.status !== "running") continue;
        job.status = "queued";
        delete job.startedAt;
        recovered += 1;
      }
      return recovered;
    });
  }

  #getState(): PersistedState {
    if (!this.#state) throw new Error("JobStore.load() must be called first.");
    return this.#state;
  }

  async #mutate<T>(operation: (state: PersistedState) => T): Promise<T> {
    let result: T | undefined;
    const pending = this.#writeChain.then(async () => {
      const nextState = structuredClone(this.#getState());
      result = operation(nextState);
      await this.#persist(nextState);
      this.#state = nextState;
    });

    this.#writeChain = pending.catch(() => undefined);
    await pending;
    return result as T;
  }

  async #persist(state: PersistedState): Promise<void> {
    const temporary = `${this.#stateFile}.tmp`;
    await writeFile(
      temporary,
      `${JSON.stringify(state, null, 2)}\n`,
      "utf8",
    );
    await rename(temporary, this.#stateFile);
  }
}
