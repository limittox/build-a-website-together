// @vitest-environment node

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { loadConfig } from "../../../src/config";
import { createViteConfig } from "../../vite.config";

const managedVariables = [
  "CONTROL_PORT",
  "SITE_PORT",
  "BUILD_RUNNER",
  "BUILD_HOST_RUNTIME_DIR",
  "HISTORY_SITE_URL",
  "HISTORY_DOMAIN",
  "MAX_PROMPT_LENGTH",
] as const;
const originalEnvironment = new Map<string, string | undefined>();

function restoreEnvironment(): void {
  for (const name of managedVariables) {
    const value = originalEnvironment.get(name);
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
}

beforeEach(() => {
  for (const name of managedVariables) {
    originalEnvironment.set(name, process.env[name]);
    delete process.env[name];
  }
  process.env.BUILD_RUNNER = "local";
});

afterEach(() => {
  restoreEnvironment();
  originalEnvironment.clear();
});

describe("server port configuration", () => {
  it("caps the configurable prompt limit at the durable manifest boundary", () => {
    process.env.MAX_PROMPT_LENGTH = "9000";
    expect(loadConfig().maxPromptLength).toBe(8_000);

    process.env.MAX_PROMPT_LENGTH = "7999";
    expect(loadConfig().maxPromptLength).toBe(7_999);
  });

  it.each([
    [undefined, 3_000, 4_173],
    ["", 3_000, 4_173],
    ["  \t ", 3_000, 4_173],
  ] as const)(
    "uses defaults when both port variables are %s",
    (raw, controlPort, sitePort) => {
      if (raw !== undefined) {
        process.env.CONTROL_PORT = raw;
        process.env.SITE_PORT = raw;
      }

      expect(loadConfig()).toMatchObject({ controlPort, sitePort });
    },
  );

  it.each(["3000@evil.example", "0", "65536"])(
    "rejects hostile or out-of-range CONTROL_PORT %s",
    (raw) => {
      process.env.CONTROL_PORT = raw;
      expect(() => loadConfig()).toThrow(
        "CONTROL_PORT must be an integer between 1 and 65535.",
      );
    },
  );

  it.each(["4173@evil.example", "0", "65536"])(
    "rejects hostile or out-of-range SITE_PORT %s",
    (raw) => {
      process.env.SITE_PORT = raw;
      expect(() => loadConfig()).toThrow(
        "SITE_PORT must be an integer between 1 and 65535.",
      );
    },
  );

  it("accepts the upper valid boundary for both server ports", () => {
    process.env.CONTROL_PORT = " 65535 ";
    process.env.SITE_PORT = "65535";
    expect(loadConfig()).toMatchObject({
      controlPort: 65_535,
      sitePort: 65_535,
    });
  });

  it.each([undefined, "", " \t", "4200", " 65535 "])(
    "keeps server and Vite CONTROL_PORT interpretation aligned for %s",
    (raw) => {
      if (raw !== undefined) process.env.CONTROL_PORT = raw;
      const serverPort = loadConfig().controlPort;
      const processEnvironment = raw === undefined ? {} : { CONTROL_PORT: raw };
      const viteConfig = createViteConfig(
        "development",
        processEnvironment,
        () => ({}),
      );

      expect(viteConfig.server?.proxy?.["/api"]).toMatchObject({
        target: `http://127.0.0.1:${serverPort}`,
      });
    },
  );
});
