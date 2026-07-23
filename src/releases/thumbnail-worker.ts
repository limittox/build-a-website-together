import { EventEmitter } from "node:events";
import type { Job } from "../types.js";
import { isReleaseId } from "./release-catalog.js";
import { ReleaseArchiveStore } from "./release-archive-store.js";
import type { ThumbnailCapture } from "./thumbnail-capture.js";

export interface ThumbnailWorkerOptions {
  archive: ReleaseArchiveStore;
  capture: ThumbnailCapture;
  events: EventEmitter;
}

function errorMessage(error: unknown): string {
  const value = error instanceof Error ? error.stack || error.message : String(error);
  return value.slice(0, 1_000);
}

function logFailure(error: unknown): void {
  console.warn("Could not update generation thumbnail metadata:", error);
}

function isPublishedJob(job: Job): job is Job & {
  releaseId: string;
  status: "published" | "published_error";
} {
  return (job.status === "published" || job.status === "published_error") &&
    typeof job.releaseId === "string";
}

export class ThumbnailWorker {
  readonly #archive: ReleaseArchiveStore;
  readonly #capture: ThumbnailCapture;
  readonly #events: EventEmitter;
  readonly #queued = new Set<string>();
  readonly #attempted = new Set<string>();
  readonly #pending: string[] = [];
  #drainPromise: Promise<void> | undefined;
  #closed = false;
  #closePromise: Promise<void> | undefined;

  constructor(options: ThumbnailWorkerOptions) {
    this.#archive = options.archive;
    this.#capture = options.capture;
    this.#events = options.events;
  }

  enqueue(releaseId: string): void {
    if (this.#closed || !isReleaseId(releaseId) ||
        this.#queued.has(releaseId) || this.#attempted.has(releaseId)) {
      return;
    }
    this.#queued.add(releaseId);
    this.#pending.push(releaseId);
    this.#startDrain();
  }

  async reconcile(jobs: Job[]): Promise<void> {
    for (const job of jobs.filter(isPublishedJob)) {
      const manifest = await this.#archive.ensureLegacy(job);
      if (manifest && manifest.thumbnail.state !== "ready") {
        this.enqueue(job.releaseId);
      }
    }
  }

  async idle(): Promise<void> {
    while (this.#drainPromise) await this.#drainPromise;
  }

  close(): Promise<void> {
    if (!this.#closePromise) {
      this.#closed = true;
      this.#closePromise = this.#close();
    }
    return this.#closePromise;
  }

  #startDrain(): void {
    if (this.#drainPromise) return;
    this.#drainPromise = this.#drain().finally(() => {
      this.#drainPromise = undefined;
      if (this.#pending.length > 0) this.#startDrain();
    });
  }

  async #drain(): Promise<void> {
    let releaseId = this.#pending.shift();
    while (releaseId) {
      this.#queued.delete(releaseId);
      this.#attempted.add(releaseId);
      try {
        const manifest = await this.#archive.read(releaseId);
        if (manifest && manifest.thumbnail.state !== "ready") {
          const jpeg = await this.#capture.capture(releaseId);
          await this.#archive.writeThumbnail(releaseId, jpeg);
        }
      } catch (error) {
        await this.#archive.markThumbnailFailed(releaseId, errorMessage(error)).catch(logFailure);
      } finally {
        this.#events.emit("state_changed");
      }
      releaseId = this.#pending.shift();
    }
  }

  async #close(): Promise<void> {
    await this.idle();
    await this.#capture.close();
  }
}
