import path from "node:path";
import type { AppConfig } from "../config.js";

export interface RuntimePaths {
  root: string;
  stateFile: string;
  currentReleaseFile: string;
  canonicalSource: string;
  workspaces: string;
  releases: string;
  seedSite: string;
  seedRelease: string;
}

export function createRuntimePaths(config: AppConfig): RuntimePaths {
  return {
    root: config.runtimeDir,
    stateFile: path.join(config.runtimeDir, "state.json"),
    currentReleaseFile: path.join(config.runtimeDir, "current-release.json"),
    canonicalSource: path.join(config.runtimeDir, "site-source"),
    workspaces: path.join(config.runtimeDir, "workspaces"),
    releases: path.join(config.runtimeDir, "releases"),
    seedSite: path.join(config.projectRoot, "seed-site"),
    seedRelease: path.join(config.projectRoot, "seed-release"),
  };
}
