import { randomUUID } from "node:crypto";
import { readFile, rename, writeFile } from "node:fs/promises";
import type { Job, PersistedState } from "../types.js";

const MAX_BUILD_LOG_CHARACTERS = 20_000;

function assertState(value: unknown): asserts value is PersistedState {
  if (
    typeof value !== "object" ||
    value === null ||
    !("version" in value) ||
    value.version !== 1 ||
    !("currentReleaseId" in value) ||
    typeof value.currentReleaseId !== "string" ||
    !("jobs" in value) ||
    !Array.isArray(value.jobs)
  ) {
    throw new Error("The durable job store is not a supported state file.");
  }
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
    this.#state = parsed;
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

  async setRelease(
    releaseId: string,
    lastBuildError: string | null,
  ): Promise<void> {
    await this.#mutate((state) => {
      state.currentReleaseId = releaseId;
      if (lastBuildError === null) {
        delete state.lastBuildError;
      } else {
        state.lastBuildError = lastBuildError.slice(-MAX_BUILD_LOG_CHARACTERS);
      }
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
      result = operation(this.#getState());
      await this.#persist();
    });

    this.#writeChain = pending.catch(() => undefined);
    await pending;
    return result as T;
  }

  async #persist(): Promise<void> {
    const temporary = `${this.#stateFile}.tmp`;
    await writeFile(
      temporary,
      `${JSON.stringify(this.#getState(), null, 2)}\n`,
      "utf8",
    );
    await rename(temporary, this.#stateFile);
  }
}
