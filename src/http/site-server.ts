import { access, lstat, readFile, realpath } from "node:fs/promises";
import path from "node:path";
import express, { type Express, type NextFunction, type Request, type Response } from "express";
import type { RuntimePaths } from "../runtime/paths.js";

interface ReleasePointer {
  releaseId: string;
}

async function isSafeFile(root: string, target: string): Promise<boolean> {
  try {
    await access(target);
    const details = await lstat(target);
    if (details.isSymbolicLink() || !details.isFile()) return false;

    const resolvedRoot = await realpath(root);
    const resolvedTarget = await realpath(target);
    const boundary = `${resolvedRoot}${path.sep}`;
    return resolvedTarget.startsWith(boundary);
  } catch {
    return false;
  }
}

async function currentReleaseDirectory(paths: RuntimePaths): Promise<string> {
  const pointer = JSON.parse(
    await readFile(paths.currentReleaseFile, "utf8"),
  ) as Partial<ReleasePointer>;
  if (
    typeof pointer.releaseId !== "string" ||
    !/^[a-zA-Z0-9-]+$/.test(pointer.releaseId)
  ) {
    throw new Error("The current release pointer is invalid.");
  }
  return path.join(paths.releases, pointer.releaseId);
}

export function createSiteServer(paths: RuntimePaths): Express {
  const app = express();
  app.disable("x-powered-by");

  app.use(async (
    request: Request,
    response: Response,
    next: NextFunction,
  ) => {
    try {
      const releaseDirectory = await currentReleaseDirectory(paths);
      const requested = path.resolve(releaseDirectory, `.${request.path}`);
      const boundary = `${path.resolve(releaseDirectory)}${path.sep}`;
      const indexFile = path.join(releaseDirectory, "index.html");
      const requestedIsSafe = requested.startsWith(boundary) &&
        (await isSafeFile(releaseDirectory, requested));
      const safeTarget = requestedIsSafe
        ? requested
        : (await isSafeFile(releaseDirectory, indexFile) ? indexFile : undefined);
      if (!safeTarget) {
        throw new Error("The current release does not contain a safe index.html file.");
      }

      response.setHeader("Cache-Control", "no-store");
      response.setHeader("Cross-Origin-Resource-Policy", "cross-origin");
      response.sendFile(path.relative(releaseDirectory, safeTarget), {
        root: releaseDirectory,
        dotfiles: "allow",
      }, (error) => {
        if (error) next(error);
      });
    } catch (error) {
      next(error);
    }
  });

  return app;
}
