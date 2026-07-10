import path from "node:path";
import process from "node:process";
import dotenv from "dotenv";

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

function booleanValue(name: string, fallback: boolean): boolean {
  const raw = process.env[name];
  if (raw === undefined || raw.trim() === "") return fallback;
  if (raw.toLowerCase() === "true") return true;
  if (raw.toLowerCase() === "false") return false;
  throw new Error(`${name} must be either true or false.`);
}

export function loadConfig(): AppConfig {
  const projectRoot = process.cwd();
  const controlPort = positiveInteger("CONTROL_PORT", 3000);
  const sitePort = positiveInteger("SITE_PORT", 4173);
  const runtimeSetting = process.env.RUNTIME_DIR?.trim() || "runtime";
  const key = process.env.OPENROUTER_API_KEY?.trim();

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
    maxPromptLength: positiveInteger("MAX_PROMPT_LENGTH", 8_000),
    rateLimitMax: positiveInteger("RATE_LIMIT_MAX", 3),
    rateLimitWindowMs: positiveInteger("RATE_LIMIT_WINDOW_MS", 60_000),
    agentMaxTurns: positiveInteger("AGENT_MAX_TURNS", 24),
    buildTimeoutMs: positiveInteger("BUILD_TIMEOUT_MS", 120_000),
  };
}
