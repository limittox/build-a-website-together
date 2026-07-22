import { EventEmitter } from "node:events";
import path from "node:path";
import express, {
  type ErrorRequestHandler,
  type Express,
  type Request,
  type Response,
} from "express";
import type { AppConfig } from "../config.js";
import type { JobRunner } from "../queue/job-runner.js";
import type { ReleaseCatalog } from "../releases/release-catalog.js";
import type { JobStore } from "../store/job-store.js";
import { normalizeGenerationMetadata } from "../releases/generation-metadata.js";
import type {
  Job,
  ReleaseHistoryItem,
} from "../types.js";
import type {
  ControlConfigResponse,
  ControlStateResponse,
  PromptAcceptedResponse,
  PromptRequest,
  ReleaseHistoryResponse,
} from "../shared/contracts.js";
import { RateLimiter } from "./rate-limiter.js";

function requestIp(request: Request): string {
  return request.ip || request.socket.remoteAddress || "unknown";
}

export function createControlServer(options: {
  config: AppConfig;
  store: JobStore;
  runner: JobRunner;
  catalog: ReleaseCatalog;
  events: EventEmitter;
}): Express {
  const { config, store, runner, catalog, events } = options;
  const limiter = new RateLimiter(config.rateLimitMax, config.rateLimitWindowMs);
  const app = express();
  app.disable("x-powered-by");
  if (config.trustProxyHops > 0) {
    app.set("trust proxy", config.trustProxyHops);
  }
  app.use(express.json({ limit: "32kb" }));

  app.get("/health", (_request, response) => {
    response.json({
      ok: true,
      workerRunning: runner.isRunning,
      agentMode: config.mockAgent ? "mock" : "openrouter",
    });
  });

  app.get("/api/config", (_request, response) => {
    const configResponse = {
      publicSiteUrl: config.publicSiteUrl,
      maxPromptLength: config.maxPromptLength,
      rateLimitMax: config.rateLimitMax,
      rateLimitWindowMs: config.rateLimitWindowMs,
    } satisfies ControlConfigResponse;
    response.json(configResponse);
  });

  app.get("/api/state", async (_request, response, next) => {
    try {
      const state = await store.snapshot();
      const jobs = state.jobs.slice(-50).map((job) => {
        const { buildLog: _buildLog, ...publicJob } = job;
        return publicJob;
      });
      const stateResponse = {
        version: 1,
        currentReleaseId: state.currentReleaseId,
        currentReleaseRevision: state.currentReleaseRevision,
        ...(state.lastBuildError !== undefined
          ? { lastBuildError: state.lastBuildError }
          : {}),
        jobs,
      } satisfies ControlStateResponse;
      response.json(stateResponse);
    } catch (error) {
      next(error);
    }
  });

  app.get("/api/history", async (_request, response, next) => {
    try {
      const state = await store.snapshot();
      const available = await catalog.availableIds();
      const items = state.jobs
        .filter((job): job is Job & {
          releaseId: string;
          status: "published" | "published_error";
        } =>
          (job.status === "published" || job.status === "published_error") &&
          typeof job.releaseId === "string")
        .slice(-100)
        .reverse()
        .map((job): ReleaseHistoryItem => {
          const metadata = normalizeGenerationMetadata(job.prompt);
          return {
            jobId: job.id,
            releaseId: job.releaseId,
            prompt: job.prompt,
            ...metadata,
            status: job.status,
            publishedAt: job.finishedAt || job.createdAt,
            available: available.has(job.releaseId),
            current: state.currentReleaseId === job.releaseId,
            thumbnailState: available.has(job.releaseId) ? "pending" : "unavailable",
          } satisfies ReleaseHistoryItem;
        });
      const historyResponse = {
        currentReleaseId: state.currentReleaseId,
        currentReleaseRevision: state.currentReleaseRevision,
        historySiteUrl: config.historySiteUrl,
        items,
      } satisfies ReleaseHistoryResponse;
      response.json(historyResponse);
    } catch (error) {
      next(error);
    }
  });

  app.post("/api/prompts", async (
    request: Request<Record<string, never>, unknown, PromptRequest>,
    response,
    next,
  ) => {
    try {
      const prompt = typeof request.body?.prompt === "string"
        ? request.body.prompt.trim()
        : "";
      if (!prompt) {
        response.status(400).json({ error: "Write a prompt before submitting." });
        return;
      }
      if (prompt.length > config.maxPromptLength) {
        response.status(400).json({
          error: `Prompts can contain at most ${config.maxPromptLength} characters.`,
        });
        return;
      }

      const limit = limiter.consume(requestIp(request));
      if (!limit.allowed) {
        response.setHeader("Retry-After", String(limit.retryAfterSeconds));
        response.status(429).json({
          error: `The queue has heard enough from this connection for now. Try again in ${limit.retryAfterSeconds} seconds.`,
          retryAfterSeconds: limit.retryAfterSeconds,
        });
        return;
      }

      const job = await store.enqueue(prompt);
      const queuePosition = await store.queuePosition(job.id) ?? 1;
      events.emit("state_changed");
      runner.kick();
      const promptResponse = { job, queuePosition } satisfies PromptAcceptedResponse;
      response.status(202).json(promptResponse);
    } catch (error) {
      next(error);
    }
  });

  app.get("/api/events", (_request: Request, response: Response) => {
    response.status(200);
    response.setHeader("Content-Type", "text/event-stream");
    response.setHeader("Cache-Control", "no-cache, no-transform");
    response.setHeader("Connection", "keep-alive");
    response.flushHeaders();

    const send = (): void => {
      response.write(`event: state_changed\ndata: {"type":"state_changed"}\n\n`);
    };
    send();
    events.on("state_changed", send);
    const heartbeat = setInterval(() => response.write(": heartbeat\n\n"), 20_000);

    response.on("close", () => {
      clearInterval(heartbeat);
      events.off("state_changed", send);
    });
  });

  app.use(express.static(path.join(config.projectRoot, "dist", "client"), {
    etag: true,
    maxAge: 0,
  }));

  const errorHandler: ErrorRequestHandler = (error, _request, response, _next) => {
    const isJsonSyntax = error instanceof SyntaxError && "body" in error;
    response.status(isJsonSyntax ? 400 : 500).json({
      error: isJsonSyntax
        ? "The request body is not valid JSON."
        : "The control plane hit an unexpected error.",
    });
  };
  app.use(errorHandler);

  return app;
}
