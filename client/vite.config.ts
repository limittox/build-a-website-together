import path from "node:path";
import { fileURLToPath } from "node:url";
import react from "@vitejs/plugin-react";
import { loadEnv, type UserConfig } from "vite";
import { defineConfig } from "vitest/config";
import { parsePort } from "../src/shared/port";

type LoadEnvironment = (
  mode: string,
  envDir: string,
  prefixes: string,
) => Record<string, string>;

const clientRoot = path.resolve(fileURLToPath(new URL(".", import.meta.url)));
const projectRoot = path.resolve(fileURLToPath(new URL("../", import.meta.url)));

export function createViteConfig(
  mode: string,
  processEnvironment: NodeJS.ProcessEnv = process.env,
  loadEnvironment: LoadEnvironment = loadEnv,
): UserConfig {
  const fileEnvironment = loadEnvironment(mode, projectRoot, "CONTROL_PORT");
  const configuredControlPort = processEnvironment.CONTROL_PORT !== undefined
    ? processEnvironment.CONTROL_PORT
    : fileEnvironment.CONTROL_PORT;
  const controlPort = parsePort("CONTROL_PORT", configuredControlPort, 3_000);

  return {
    root: clientRoot,
    envDir: projectRoot,
    plugins: [react()],
    build: {
      outDir: path.join(projectRoot, "dist", "client"),
      emptyOutDir: true,
    },
    server: {
      port: 5_173,
      proxy: {
        "/api": {
          target: `http://127.0.0.1:${controlPort}`,
          changeOrigin: true,
        },
      },
    },
    test: {
      environment: "jsdom",
      setupFiles: ["./src/test/setup.ts"],
      include: ["src/**/*.test.{ts,tsx}"],
    },
  };
}

export default defineConfig(({ mode }) => createViteConfig(mode));
