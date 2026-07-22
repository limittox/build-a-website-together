// @vitest-environment node

import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { createViteConfig } from "../../vite.config";

describe("Vite development proxy configuration", () => {
  it("loads CONTROL_PORT from the repository root environment", () => {
    const loadEnvironment = vi.fn().mockReturnValue({ CONTROL_PORT: "4100" });
    const expectedProjectRoot = path.resolve(import.meta.dirname, "../../..");

    const config = createViteConfig("development", {}, loadEnvironment);

    expect(loadEnvironment).toHaveBeenCalledWith(
      "development",
      expectedProjectRoot,
      "CONTROL_PORT",
    );
    expect(config.envDir).toBe(expectedProjectRoot);
    expect(config.server?.proxy?.["/api"]).toMatchObject({
      target: "http://127.0.0.1:4100",
    });
  });

  it("gives an existing process CONTROL_PORT precedence over .env", () => {
    const config = createViteConfig(
      "development",
      { CONTROL_PORT: "4200" },
      () => ({ CONTROL_PORT: "4100" }),
    );

    expect(config.server?.proxy?.["/api"]).toMatchObject({
      target: "http://127.0.0.1:4200",
    });
  });

  it("keeps an empty process CONTROL_PORT authoritative over .env", () => {
    const config = createViteConfig(
      "development",
      { CONTROL_PORT: "" },
      () => ({ CONTROL_PORT: "4100" }),
    );

    expect(config.server?.proxy?.["/api"]).toMatchObject({
      target: "http://127.0.0.1:3000",
    });
  });

  it("defaults the control proxy to port 3000", () => {
    const config = createViteConfig("development", {}, () => ({}));

    expect(config.server?.proxy?.["/api"]).toMatchObject({
      target: "http://127.0.0.1:3000",
    });
  });

  it.each(["3000@evil.example", "0", "65536"])(
    "rejects invalid CONTROL_PORT %s before constructing a proxy URL",
    (controlPort) => {
      expect(() => createViteConfig(
        "development",
        { CONTROL_PORT: controlPort },
        () => ({}),
      )).toThrow("CONTROL_PORT must be an integer between 1 and 65535.");
    },
  );

  it("accepts the upper valid CONTROL_PORT boundary", () => {
    const config = createViteConfig(
      "development",
      { CONTROL_PORT: "65535" },
      () => ({}),
    );

    expect(config.server?.proxy?.["/api"]).toMatchObject({
      target: "http://127.0.0.1:65535",
    });
  });
});
