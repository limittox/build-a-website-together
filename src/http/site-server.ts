import { access, lstat, readFile, realpath } from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import express, { type Express, type NextFunction, type Request, type Response } from "express";
import { isReleaseId } from "../releases/release-catalog.js";
import type { RuntimePaths } from "../runtime/paths.js";

interface ReleasePointer {
  releaseId: string;
}

export interface SiteServerOptions {
  historyDomain: string;
  secureHistoryCookie: boolean;
  beforeSendFile?: (target: string) => Promise<void>;
}

const SECURE_ARCHIVE_COOKIE = "__Host-archive_release";
const DEVELOPMENT_ARCHIVE_COOKIE = "archive_release_dev";

function archiveCookieName(secure: boolean): string {
  return secure ? SECURE_ARCHIVE_COOKIE : DEVELOPMENT_ARCHIVE_COOKIE;
}

function cookieValue(
  request: Request,
  name: string,
): { value?: string; valid: boolean } {
  const matches: string[] = [];
  for (const part of (request.headers.cookie || "").split(";")) {
    const separator = part.indexOf("=");
    if (separator < 0) continue;
    if (part.slice(0, separator).trim() !== name) continue;
    try {
      matches.push(decodeURIComponent(part.slice(separator + 1).trim()));
    } catch {
      return { valid: false };
    }
  }
  if (matches.length > 1) return { valid: false };
  return matches.length === 1
    ? { value: matches[0]!, valid: true }
    : { valid: true };
}

function archiveCookie(releaseId: string, secure: boolean): string {
  return [
    `${archiveCookieName(secure)}=${encodeURIComponent(releaseId)}`,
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

async function currentReleaseDirectory(paths: RuntimePaths): Promise<string | undefined> {
  const pointer = JSON.parse(
    await readFile(paths.currentReleaseFile, "utf8"),
  ) as Partial<ReleasePointer>;
  if (
    typeof pointer.releaseId !== "string" ||
    !isReleaseId(pointer.releaseId)
  ) {
    throw new Error("The current release pointer is invalid.");
  }
  return trustedReleaseDirectory(paths, pointer.releaseId);
}

function samePath(left: string, right: string): boolean {
  const normalizedLeft = path.resolve(left);
  const normalizedRight = path.resolve(right);
  return process.platform === "win32"
    ? normalizedLeft.toLowerCase() === normalizedRight.toLowerCase()
    : normalizedLeft === normalizedRight;
}

async function trustedReleaseDirectory(
  paths: RuntimePaths,
  releaseId: string,
): Promise<string | undefined> {
  if (!isReleaseId(releaseId)) return undefined;
  const releaseDirectory = path.join(paths.releases, releaseId);
  try {
    const releasesDirectory = await realpath(paths.releases);
    const details = await lstat(releaseDirectory);
    if (!details.isDirectory() || details.isSymbolicLink()) return undefined;
    const resolvedRelease = await realpath(releaseDirectory);
    return samePath(resolvedRelease, path.join(releasesDirectory, releaseId))
      ? releaseDirectory
      : undefined;
  } catch {
    return undefined;
  }
}

async function archiveReleaseDirectory(
  paths: RuntimePaths,
  releaseId: string | undefined,
): Promise<string | undefined> {
  if (!releaseId || !isReleaseId(releaseId)) return undefined;

  return trustedReleaseDirectory(paths, releaseId);
}

function archiveUnavailable(response: Response, options: SiteServerOptions): void {
  response.setHeader(
    "Set-Cookie",
    `${archiveCookieName(options.secureHistoryCookie)}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${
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
      if (request.path === "/.archive" || request.path.startsWith("/.archive/")) {
        response.status(404).type("text").send("Not found");
        return;
      }
      const isArchiveHost = request.hostname.toLowerCase() ===
        options.historyDomain.toLowerCase();
      const isArchiveEntryNavigation = isArchiveHost &&
        (request.method === "GET" || request.method === "HEAD") &&
        request.path === "/";
      const hasReleaseQuery = Object.prototype.hasOwnProperty.call(
        request.query,
        "release",
      );
      const requestedRelease = isArchiveEntryNavigation && hasReleaseQuery &&
          typeof request.query.release === "string"
        ? request.query.release
        : undefined;
      const cookie = cookieValue(
        request,
        archiveCookieName(options.secureHistoryCookie),
      );
      if (isArchiveHost && (!cookie.valid ||
        (isArchiveEntryNavigation && hasReleaseQuery && !requestedRelease))) {
        archiveUnavailable(response, options);
        return;
      }
      const selectedRelease = requestedRelease ?? cookie.value;
      const releaseDirectory = isArchiveHost
        ? await archiveReleaseDirectory(paths, selectedRelease)
        : await currentReleaseDirectory(paths);
      if (!releaseDirectory) {
        archiveUnavailable(response, options);
        return;
      }

      if (requestedRelease) {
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
        if (isArchiveHost) {
          archiveUnavailable(response, options);
          return;
        }
        throw new Error("The current release does not contain a safe index.html file.");
      }

      response.setHeader("Cache-Control", "no-store");
      response.setHeader("Cross-Origin-Resource-Policy", "cross-origin");
      await options.beforeSendFile?.(safeTarget);
      response.sendFile(path.relative(releaseDirectory, safeTarget), {
        root: releaseDirectory,
        dotfiles: "allow",
      }, (error) => {
        if (!error) return;
        const code = (error as NodeJS.ErrnoException).code;
        if (
          isArchiveHost &&
          !response.headersSent &&
          (code === "ENOENT" || code === "ENOTDIR")
        ) {
          archiveUnavailable(response, options);
          return;
        }
        next(error);
      });
    } catch (error) {
      next(error);
    }
  });

  return app;
}
