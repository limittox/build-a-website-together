import { access, readFile, stat } from "node:fs/promises";
import path from "node:path";
import express, { type Express, type NextFunction, type Request, type Response } from "express";
import type { RuntimePaths } from "../runtime/paths.js";

interface ReleasePointer {
  releaseId: string;
}

async function isFile(target: string): Promise<boolean> {
  try {
    await access(target);
    return (await stat(target)).isFile();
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
      const safeTarget = requested.startsWith(boundary) && (await isFile(requested))
        ? requested
        : path.join(releaseDirectory, "index.html");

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
