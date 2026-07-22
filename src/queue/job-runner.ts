import { EventEmitter } from "node:events";
import { cp, mkdir, rm } from "node:fs/promises";
import path from "node:path";
import type { AppConfig } from "../config.js";
import type { Agent, AgentResult, BuildResult } from "../types.js";
import type { RuntimePaths } from "../runtime/paths.js";
import type { JobStore } from "../store/job-store.js";
import { runBuild, type DockerBuildOptions } from "../build/run-build.js";
import { Publisher } from "../releases/publisher.js";
import { normalizeGenerationMetadata } from "../releases/generation-metadata.js";

interface ThumbnailEnqueuer {
  enqueue(releaseId: string): void;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.stack || error.message : String(error);
}

class PublicationRecordError extends Error {
  constructor(cause: unknown) {
    super("The release was selected but its durable publication record failed.", {
      cause,
    });
    this.name = "PublicationRecordError";
  }
}

function dockerBuildOptions(
  config: AppConfig,
  paths: RuntimePaths,
  workspace: string,
): DockerBuildOptions | undefined {
  if (config.buildRunner !== "docker") return undefined;
  if (!config.buildHostRuntimeDir) {
    throw new Error("Docker build isolation is missing its host runtime path.");
  }

  const relative = path.relative(paths.root, workspace);
  if (
    !relative ||
    path.isAbsolute(relative) ||
    relative === ".." ||
    relative.startsWith(`..${path.sep}`)
  ) {
    throw new Error("The generated-build workspace is outside the runtime directory.");
  }

  return {
    hostWorkspace: path.join(config.buildHostRuntimeDir, relative),
    image: config.buildDockerImage,
    cpus: config.buildDockerCpus,
    memory: config.buildDockerMemory,
    pidsLimit: config.buildDockerPidsLimit,
    workspaceSize: config.buildWorkspaceSize,
    maxReleaseBytes: config.maxReleaseBytes,
  };
}

export class JobRunner {
  readonly #config: AppConfig;
  readonly #paths: RuntimePaths;
  readonly #store: JobStore;
  readonly #agent: Agent;
  readonly #publisher: Publisher;
  readonly #thumbnails: ThumbnailEnqueuer;
  readonly #events: EventEmitter;
  #running = false;

  constructor(options: {
    config: AppConfig;
    paths: RuntimePaths;
    store: JobStore;
    agent: Agent;
    publisher: Publisher;
    thumbnails: ThumbnailEnqueuer;
    events: EventEmitter;
  }) {
    this.#config = options.config;
    this.#paths = options.paths;
    this.#store = options.store;
    this.#agent = options.agent;
    this.#publisher = options.publisher;
    this.#thumbnails = options.thumbnails;
    this.#events = options.events;
  }

  get isRunning(): boolean {
    return this.#running;
  }

  kick(): void {
    if (this.#running) return;
    this.#running = true;
    void this.#drain()
      .catch((error: unknown) => {
        console.error("Job runner stopped unexpectedly:", error);
      })
      .finally(async () => {
        this.#running = false;
        this.#emitChange();
        if (await this.#store.nextQueued()) this.kick();
      });
  }

  async #drain(): Promise<void> {
    let job = await this.#store.nextQueued();
    while (job) {
      const jobId = job.id;
      const workspace = path.join(this.#paths.workspaces, jobId);
      await this.#store.updateJob(job.id, {
        status: "running",
        startedAt: new Date().toISOString(),
      });
      this.#emitChange();

      try {
        await rm(workspace, { recursive: true, force: true });
        await mkdir(path.dirname(workspace), { recursive: true });
        await cp(this.#paths.canonicalSource, workspace, { recursive: true });

        let agentResult: AgentResult | undefined;
        let buildResult: BuildResult;
        try {
          const state = await this.#store.snapshot();
          agentResult = await this.#agent.edit(workspace, job.prompt, {
            ...(state.lastBuildError
              ? { previousBuildError: state.lastBuildError }
              : {}),
          });
          buildResult = await runBuild(
            workspace,
            this.#config.buildTimeoutMs,
            dockerBuildOptions(this.#config, this.#paths, workspace),
          );
        } catch (error) {
          buildResult = {
            ok: false,
            log: `Agent execution failed before a successful build.\n\n${errorMessage(error)}`,
          };
        }

        const metadata = agentResult?.metadata ?? normalizeGenerationMetadata(job.prompt);
        const publishedAt = new Date().toISOString();
        const publication = await this.#publisher.publish(
          job.id,
          workspace,
          buildResult,
          { prompt: job.prompt, publishedAt, ...metadata },
        );
        try {
          await this.#store.recordPublication(job.id, {
            releaseId: publication.releaseId,
            publishedError: publication.publishedError,
            finishedAt: publishedAt,
            summary:
              agentResult?.summary ||
              (publication.publishedError
                ? "The agent or build failed; an error release was published."
                : "Frontend published."),
            buildLog: buildResult.log,
            ...(agentResult ? { model: agentResult.model } : {}),
          });
        } catch (error) {
          throw new PublicationRecordError(error);
        }
        await this.#publisher.prune(publication.releaseId);
        this.#thumbnails.enqueue(publication.releaseId);
      } catch (error) {
        if (error instanceof PublicationRecordError) {
          console.error(error.message, error.cause);
          await this.#store.recoverInterrupted();
        } else {
          await this.#store.updateJob(job.id, {
            status: "published_error",
            finishedAt: new Date().toISOString(),
            summary: "The publication pipeline failed before selecting a new release.",
            buildLog: errorMessage(error),
          });
        }
      } finally {
        await rm(workspace, { recursive: true, force: true }).catch((error: unknown) => {
          console.warn(`Could not clean job workspace ${jobId}:`, error);
        });
        this.#emitChange();
      }

      job = await this.#store.nextQueued();
    }
  }

  #emitChange(): void {
    this.#events.emit("state_changed");
  }
}
