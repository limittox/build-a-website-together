import { mkdir, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";

const EXCLUDED_SEGMENTS = new Set([".git", "node_modules", "dist"]);
const MAX_LISTED_FILES = 500;
const MAX_READ_CHARACTERS = 200_000;
const MAX_WRITE_CHARACTERS = 1_000_000;

export type ToolName =
  | "list_files"
  | "read_file"
  | "write_file"
  | "delete_file";

function requestedPath(argumentsValue: Record<string, unknown>): string {
  const value = argumentsValue.path;
  if (typeof value !== "string" || value.trim() === "") {
    throw new Error("A non-empty path is required.");
  }
  return value;
}

export class WorkspaceTools {
  readonly #workspace: string;

  constructor(workspace: string) {
    this.#workspace = path.resolve(workspace);
  }

  resolveWorkspacePath(requested: string): string {
    if (path.isAbsolute(requested)) {
      throw new Error("Absolute paths are outside the mutable workspace.");
    }

    const portable = requested.replaceAll("\\", "/");
    const segments = portable.split("/").filter(Boolean);
    if (segments.some((segment) => segment === "..")) {
      throw new Error("Path traversal is outside the mutable workspace.");
    }
    if (segments.some((segment) => EXCLUDED_SEGMENTS.has(segment))) {
      throw new Error("That generated or internal directory is not editable.");
    }

    const target = path.resolve(this.#workspace, portable || ".");
    const boundary = `${this.#workspace}${path.sep}`;
    if (target !== this.#workspace && !target.startsWith(boundary)) {
      throw new Error("The requested path is outside the mutable workspace.");
    }
    return target;
  }

  async listFiles(requested = "."): Promise<string[]> {
    const start = this.resolveWorkspacePath(requested);
    const files: string[] = [];

    const walk = async (directory: string): Promise<void> => {
      const entries = await readdir(directory, { withFileTypes: true });
      entries.sort((left, right) => left.name.localeCompare(right.name));

      for (const entry of entries) {
        if (EXCLUDED_SEGMENTS.has(entry.name)) continue;
        const absolute = path.join(directory, entry.name);
        if (entry.isDirectory()) {
          await walk(absolute);
        } else if (entry.isFile()) {
          files.push(path.relative(this.#workspace, absolute).replaceAll("\\", "/"));
          if (files.length >= MAX_LISTED_FILES) return;
        }
        if (files.length >= MAX_LISTED_FILES) return;
      }
    };

    const startStat = await stat(start);
    if (startStat.isFile()) {
      return [path.relative(this.#workspace, start).replaceAll("\\", "/")];
    }
    await walk(start);
    return files;
  }

  async readText(requested: string): Promise<string> {
    const content = await readFile(this.resolveWorkspacePath(requested), "utf8");
    if (content.length > MAX_READ_CHARACTERS) {
      return `${content.slice(0, MAX_READ_CHARACTERS)}\n...[truncated]`;
    }
    return content;
  }

  async writeText(requested: string, content: string): Promise<void> {
    if (content.length > MAX_WRITE_CHARACTERS) {
      throw new Error(`File content exceeds ${MAX_WRITE_CHARACTERS} characters.`);
    }
    const target = this.resolveWorkspacePath(requested);
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, content, "utf8");
  }

  async deletePath(requested: string): Promise<void> {
    const target = this.resolveWorkspacePath(requested);
    if (target === this.#workspace) {
      throw new Error("The workspace root cannot be deleted.");
    }
    await rm(target, { recursive: true, force: true });
  }

  async execute(name: ToolName, argumentsValue: Record<string, unknown>): Promise<unknown> {
    switch (name) {
      case "list_files": {
        const value = argumentsValue.path;
        return this.listFiles(typeof value === "string" && value.trim() ? value : ".");
      }
      case "read_file":
        return { content: await this.readText(requestedPath(argumentsValue)) };
      case "write_file": {
        const content = argumentsValue.content;
        if (typeof content !== "string") throw new Error("String content is required.");
        await this.writeText(requestedPath(argumentsValue), content);
        return { written: true };
      }
      case "delete_file":
        await this.deletePath(requestedPath(argumentsValue));
        return { deleted: true };
    }
  }
}
