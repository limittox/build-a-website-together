import { describe, expect, it, vi } from "vitest";
import type { PromptRequest } from "../../../src/shared/contracts";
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

  it("serializes the shared prompt request contract", async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({
      job: {
        id: "job-1",
        prompt: "change it",
        status: "queued",
        createdAt: "2026-07-22T00:00:00.000Z",
      },
      queuePosition: 1,
    }), { status: 202 }));
    vi.stubGlobal("fetch", fetchMock);
    const expectedRequest = { prompt: "change it" } satisfies PromptRequest;

    await submitPrompt(expectedRequest.prompt);

    expect(fetchMock).toHaveBeenCalledWith("/api/prompts", expect.objectContaining({
      body: JSON.stringify(expectedRequest),
    }));
  });

  it("normalizes a non-JSON error", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("bad gateway", {
      status: 502,
    })));
    await expect(getConfig()).rejects.toThrow("Request failed with status 502.");
  });
});
