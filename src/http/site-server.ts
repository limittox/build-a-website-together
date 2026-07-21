import { access, lstat, readFile, realpath } from "node:fs/promises";
import path from "node:path";
import express, { type Express, type NextFunction, type Request, type Response } from "express";
import { isReleaseId } from "../releases/release-catalog.js";
import type { RuntimePaths } from "../runtime/paths.js";

interface ReleasePointer {
  releaseId: string;
}

export interface SiteServerOptions {
  historyDomain: string;
  secureHistoryCookie: boolean;
}

const ARCHIVE_COOKIE = "archive_release";

function cookieValue(request: Request, name: string): string | undefined {
  for (const part of (request.headers.cookie || "").split(";")) {
    const separator = part.indexOf("=");
    if (separator < 0) continue;
    if (part.slice(0, separator).trim() !== name) continue;
    try {
      return decodeURIComponent(part.slice(separator + 1).trim());
    } catch {
      return undefined;
    }
  }
  return undefined;
}

function archiveCookie(releaseId: string, secure: boolean): string {
  return [
    `${ARCHIVE_COOKIE}=${encodeURIComponent(releaseId)}`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    ...(secure ? ["Secure"] : []),
  ].join("; ");
}

function archiveUnavailablePage(): string {
  return "<!doctype html><html lang=\"en\"><head><meta charset=\"utf-8\"><title>Archive unavailable</title></head><body><h1>Archive unavailable</h1><p>This release is no longer available.</p></body></html>";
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
    !isReleaseId(pointer.releaseId)
  ) {
    throw new Error("The current release pointer is invalid.");
  }
  return path.join(paths.releases, pointer.releaseId);
}

async function archiveReleaseDirectory(
  paths: RuntimePaths,
  releaseId: string | undefined,
): Promise<string | undefined> {
  if (!releaseId || !isReleaseId(releaseId)) return undefined;

  const releaseDirectory = path.join(paths.releases, releaseId);
  try {
    const details = await lstat(releaseDirectory);
    return details.isDirectory() && !details.isSymbolicLink()
      ? releaseDirectory
      : undefined;
  } catch {
    return undefined;
  }
}

function archiveUnavailable(response: Response, options: SiteServerOptions): void {
  response.setHeader(
    "Set-Cookie",
    `${ARCHIVE_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${
      options.secureHistoryCookie ? "; Secure" : ""
    }`,
  );
  response.status(404).type("html").send(archiveUnavailablePage());
}

export function createSiteServer(
  paths: RuntimePaths,
  options: SiteServerOptions,
): Express {
  const app = express();
  app.disable("x-powered-by");

  app.use(async (
    request: Request,
    response: Response,
    next: NextFunction,
  ) => {
    try {
      const isArchiveHost = request.hostname.toLowerCase() ===
        options.historyDomain.toLowerCase();
      const requestedRelease = typeof request.query.release === "string"
        ? request.query.release
        : undefined;
      const selectedRelease = requestedRelease ??
        cookieValue(request, ARCHIVE_COOKIE);
      const releaseDirectory = isArchiveHost
        ? await archiveReleaseDirectory(paths, selectedRelease)
        : await currentReleaseDirectory(paths);
      if (!releaseDirectory) {
        archiveUnavailable(response, options);
        return;
      }

      if (isArchiveHost && requestedRelease) {
        response.setHeader(
          "Set-Cookie",
          archiveCookie(requestedRelease, options.secureHistoryCookie),
        );
      }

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
