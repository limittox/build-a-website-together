import { randomUUID } from "node:crypto";
import {
  access,
  cp,
  mkdir,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import process from "node:process";
import path from "node:path";
import type { BuildResult, PublishResult } from "../types.js";
import {
  type ReleaseRetentionLimits,
  ReleaseCatalog,
} from "./release-catalog.js";
import type { RuntimePaths } from "../runtime/paths.js";
import type { GenerationCategory } from "../shared/contracts.js";
import { ReleaseArchiveStore } from "./release-archive-store.js";

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}

async function exists(target: string): Promise<boolean> {
  try {
    await access(target);
    return true;
  } catch {
    return false;
  }
}

function shouldCopySource(workspace: string, source: string): boolean {
  const relative = path.relative(workspace, source);
  if (!relative) return true;
  const firstSegment = relative.split(path.sep)[0];
  return !new Set([
    ".build-home",
    ".build-output",
    ".build-tmp",
    ".git",
    "dist",
    "node_modules",
  ]).has(firstSegment ?? "");
}

function errorPage(log: string): string {
  const safeLog = escapeHtml(log || "The agent stopped before producing build output.");
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>This build broke</title>
    <style>
      :root{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;color:#f8ede7;background:#1d1715}*{box-sizing:border-box}body{margin:0;min-height:100vh;background:radial-gradient(circle at 10% 0,rgba(190,74,47,.26),transparent 36rem),#1d1715}main{width:min(74rem,100%);margin:auto;padding:clamp(3rem,8vw,8rem) clamp(1.25rem,5vw,4rem) 12rem}.label{color:#ee8e6c;text-transform:uppercase;letter-spacing:.16em;font:700 .75rem/1 ui-sans-serif,system-ui}h1{max-width:14ch;margin:1rem 0;font:600 clamp(3rem,8vw,7rem)/.92 ui-sans-serif,system-ui;letter-spacing:-.06em}.lede{max-width:44rem;color:#c8b7af;font:400 1.05rem/1.65 ui-sans-serif,system-ui}pre{margin:3rem 0 0;padding:1.25rem;border:1px solid #513832;border-radius:1rem;background:#130f0e;color:#e9c8bc;overflow:auto;white-space:pre-wrap;word-break:break-word;font-size:.78rem;line-height:1.55}
    </style>
  </head>
  <body><main><p class="label">Published build error</p><h1>The site is broken. Good.</h1><p class="lede">The source changes are still here. Use the permanent prompt box to ask the next agent to repair this build or turn it into something completely different.</p><pre>${safeLog}</pre></main></body>
</html>`;
}

export class Publisher {
  readonly #paths: RuntimePaths;
  readonly #catalog: ReleaseCatalog;
  readonly #retention: ReleaseRetentionLimits;
  readonly #archive: ReleaseArchiveStore;

  constructor(
    paths: RuntimePaths,
    catalog: ReleaseCatalog,
    retention: ReleaseRetentionLimits,
    archive: ReleaseArchiveStore,
  ) {
    this.#paths = paths;
    this.#catalog = catalog;
    this.#retention = retention;
    this.#archive = archive;
  }

  async publish(
    jobId: string,
    workspace: string,
    buildResult: BuildResult,
    metadata: {
      prompt: string;
      title: string;
      category: GenerationCategory;
      publishedAt: string;
    },
  ): Promise<PublishResult> {
    await this.#promoteSource(workspace);

    const releaseId = `${jobId}-${randomUUID()}`;
    const releaseDirectory = path.join(this.#paths.releases, releaseId);
    await mkdir(releaseDirectory, { recursive: true });

    if (buildResult.ok && buildResult.outputDirectory) {
      await cp(buildResult.outputDirectory, releaseDirectory, { recursive: true });
    } else {
      await writeFile(
        path.join(releaseDirectory, "index.html"),
        errorPage(buildResult.log),
        "utf8",
      );
    }

    await this.#archive.prepareForPublication(releaseId);
    await this.#archive.writeInitial(releaseId, {
      jobId,
      prompt: metadata.prompt,
      title: metadata.title,
      category: metadata.category,
      status: buildResult.ok ? "published" : "published_error",
      publishedAt: metadata.publishedAt,
    });

    const temporaryPointer = `${this.#paths.currentReleaseFile}.tmp-${process.pid}-${randomUUID()}`;
    await writeFile(
      temporaryPointer,
      `${JSON.stringify({ releaseId }, null, 2)}\n`,
      "utf8",
    );
    await rename(temporaryPointer, this.#paths.currentReleaseFile);

    return { releaseId, publishedError: !buildResult.ok };
  }

  async prune(releaseId: string): Promise<void> {
    await this.#catalog.prune(releaseId, this.#retention).catch((error: unknown) => {
      console.warn("Could not prune old releases:", error);
    });
  }

  async #promoteSource(workspace: string): Promise<void> {
    const next = `${this.#paths.canonicalSource}.next-${randomUUID()}`;
    const previous = `${this.#paths.canonicalSource}.previous-${randomUUID()}`;

    await cp(workspace, next, {
      recursive: true,
      filter: (source) => shouldCopySource(workspace, source),
    });

    const hadPrevious = await exists(this.#paths.canonicalSource);
    if (hadPrevious) await rename(this.#paths.canonicalSource, previous);

    try {
      await rename(next, this.#paths.canonicalSource);
      if (hadPrevious) await rm(previous, { recursive: true, force: true });
    } catch (error) {
      await rm(next, { recursive: true, force: true });
      if (hadPrevious && !(await exists(this.#paths.canonicalSource))) {
        await rename(previous, this.#paths.canonicalSource);
      }
      throw error;
    }
  }
}
