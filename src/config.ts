import path from "node:path";
import process from "node:process";
import dotenv from "dotenv";
import { parsePort } from "./shared/port.js";
import { MAX_DURABLE_PROMPT_CODE_POINTS } from "./shared/contracts.js";

dotenv.config({ quiet: true });

export interface AppConfig {
  projectRoot: string;
  runtimeDir: string;
  controlPort: number;
  sitePort: number;
  publicSiteUrl: string;
  openRouterApiKey?: string;
  openRouterModel: string;
  mockAgent: boolean;
  maxPromptLength: number;
  rateLimitMax: number;
  rateLimitWindowMs: number;
  agentMaxTurns: number;
  buildTimeoutMs: number;
  buildRunner: "local" | "docker";
  buildHostRuntimeDir?: string;
  buildDockerImage: string;
  buildDockerCpus: number;
  buildDockerMemory: string;
  buildDockerPidsLimit: number;
  buildWorkspaceSize: string;
  maxReleaseBytes: number;
  maxReleases: number;
  historySiteUrl: string;
  historyDomain: string;
  maxReleaseStorageBytes: number;
  trustProxyHops: number;
}

function positiveInteger(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw.trim() === "") return fallback;

  const value = Number.parseInt(raw, 10);
  if (!Number.isInteger(value) || value <= 0) {
    throw new Error(`${name} must be a positive integer.`);
  }
  return value;
}

function nonNegativeInteger(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw.trim() === "") return fallback;

  const value = Number.parseInt(raw, 10);
  if (!Number.isInteger(value) || value < 0) {
    throw new Error(`${name} must be a non-negative integer.`);
  }
  return value;
}

function positiveNumber(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw.trim() === "") return fallback;

  const value = Number.parseFloat(raw);
  if (!Number.isFinite(value) || value <= 0) {
    throw new Error(`${name} must be a positive number.`);
  }
  return value;
}

function dockerSize(name: string, fallback: string): string {
  const value = process.env[name]?.trim() || fallback;
  if (!/^\d+(?:\.\d+)?[kmgt]$/i.test(value)) {
    throw new Error(`${name} must be a Docker size such as 512m or 2g.`);
  }
  return value.toLowerCase();
}

function buildRunner(): "local" | "docker" {
  const value = process.env.BUILD_RUNNER?.trim().toLowerCase() || "local";
  if (value === "local" || value === "docker") return value;
  throw new Error("BUILD_RUNNER must be either local or docker.");
}

function booleanValue(name: string, fallback: boolean): boolean {
  const raw = process.env[name];
  if (raw === undefined || raw.trim() === "") return fallback;
  if (raw.toLowerCase() === "true") return true;
  if (raw.toLowerCase() === "false") return false;
  throw new Error(`${name} must be either true or false.`);
}

export function loadConfig(): AppConfig {
  const projectRoot = process.cwd();
  const controlPort = parsePort("CONTROL_PORT", process.env.CONTROL_PORT, 3000);
  const sitePort = parsePort("SITE_PORT", process.env.SITE_PORT, 4173);
  const runtimeSetting = process.env.RUNTIME_DIR?.trim() || "runtime";
  const key = process.env.OPENROUTER_API_KEY?.trim();
  const selectedBuildRunner = buildRunner();
  const hostRuntimeSetting = process.env.BUILD_HOST_RUNTIME_DIR?.trim();
  const historySiteUrl = process.env.HISTORY_SITE_URL?.trim() ||
    `http://history.localhost:${sitePort}`;
  const parsedHistoryUrl = new URL(historySiteUrl);
  if (!new Set(["http:", "https:"]).has(parsedHistoryUrl.protocol)) {
    throw new Error("HISTORY_SITE_URL must use http or https.");
  }
  const historyDomain = process.env.HISTORY_DOMAIN?.trim().toLowerCase() ||
    parsedHistoryUrl.hostname.toLowerCase();
  if (!/^[a-z0-9.-]+$/.test(historyDomain)) {
    throw new Error("HISTORY_DOMAIN must be a hostname.");
  }
  if (selectedBuildRunner === "docker" && !hostRuntimeSetting) {
    throw new Error("BUILD_HOST_RUNTIME_DIR is required when BUILD_RUNNER=docker.");
  }

  return {
    projectRoot,
    runtimeDir: path.resolve(projectRoot, runtimeSetting),
    controlPort,
    sitePort,
    publicSiteUrl:
      process.env.PUBLIC_SITE_URL?.trim() || `http://localhost:${sitePort}`,
    ...(key ? { openRouterApiKey: key } : {}),
    openRouterModel: process.env.OPENROUTER_MODEL?.trim() || "openai/gpt-5.2",
    mockAgent: booleanValue("MOCK_AGENT", false),
    maxPromptLength: Math.min(
      positiveInteger("MAX_PROMPT_LENGTH", MAX_DURABLE_PROMPT_CODE_POINTS),
      MAX_DURABLE_PROMPT_CODE_POINTS,
    ),
    rateLimitMax: positiveInteger("RATE_LIMIT_MAX", 3),
    rateLimitWindowMs: positiveInteger("RATE_LIMIT_WINDOW_MS", 60_000),
    agentMaxTurns: positiveInteger("AGENT_MAX_TURNS", 24),
    buildTimeoutMs: positiveInteger("BUILD_TIMEOUT_MS", 120_000),
    buildRunner: selectedBuildRunner,
    ...(hostRuntimeSetting
      ? { buildHostRuntimeDir: path.resolve(hostRuntimeSetting) }
      : {}),
    buildDockerImage:
      process.env.BUILD_DOCKER_IMAGE?.trim() || "node:22-bookworm-slim",
    buildDockerCpus: positiveNumber("BUILD_DOCKER_CPUS", 1),
    buildDockerMemory: dockerSize("BUILD_DOCKER_MEMORY", "1536m"),
    buildDockerPidsLimit: positiveInteger("BUILD_DOCKER_PIDS_LIMIT", 256),
    buildWorkspaceSize: dockerSize("BUILD_WORKSPACE_SIZE", "1g"),
    maxReleaseBytes: positiveInteger("MAX_RELEASE_BYTES", 100_000_000),
    historySiteUrl,
    historyDomain,
    maxReleases: positiveInteger("MAX_RELEASES", 100),
    maxReleaseStorageBytes: positiveInteger(
      "MAX_RELEASE_STORAGE_BYTES",
      5_000_000_000,
    ),
    trustProxyHops: nonNegativeInteger("TRUST_PROXY_HOPS", 0),
  };
}
