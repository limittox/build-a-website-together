import { describe, expect, it, vi } from "vitest";
import { getConfig, submitPrompt } from "./control-api";

describe("control-api", () => {
  it("returns typed JSON from a successful request", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(JSON.stringify({
      publicSiteUrl: "https://live.example.test",
      maxPromptLength: 8_000,
      rateLimitMax: 3,
      rateLimitWindowMs: 60_000,
    }), { status: 200 })));
    await expect(getConfig()).resolves.toMatchObject({ maxPromptLength: 8_000 });
  });

  it("uses a server error message", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(
      JSON.stringify({ error: "Try again in 10 seconds." }),
      { status: 429 },
    )));
    await expect(submitPrompt("change it")).rejects.toThrow("Try again in 10 seconds.");
  });

  it("normalizes a non-JSON error", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("bad gateway", {
      status: 502,
    })));
    await expect(getConfig()).rejects.toThrow("Request failed with status 502.");
  });
});
