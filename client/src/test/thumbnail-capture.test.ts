// @vitest-environment node

import { describe, expect, it } from "vitest";
import {
  isBlockedCaptureRequest,
  isBlockedCaptureUrl,
} from "../../../src/releases/thumbnail-capture";

const allowedOrigin = "http://127.0.0.1:4173";

describe("thumbnail capture network guard", () => {
  it.each([
    ["http://127.0.0.1:4173/asset.js", false],
    ["http://127.0.0.1:3000/api/state", true],
    ["http://localhost:3000/", true],
    ["http://10.0.0.4/", true],
    ["http://172.16.0.4/", true],
    ["http://192.168.1.4/", true],
    ["http://169.254.169.254/latest/meta-data", true],
    ["http://[::]/", true],
    ["http://[::1]/", true],
    ["https://cdn.example.com/app.js", false],
    ["file:///etc/passwd", true],
    ["data:image/png;base64,AA==", false],
  ])("blocks %s: %s", (url, blocked) => {
    expect(isBlockedCaptureUrl(url, allowedOrigin)).toBe(blocked);
  });

  it("rejects public-looking hostnames which resolve into a private network", async () => {
    await expect(isBlockedCaptureRequest(
      "https://internal.example/",
      allowedOrigin,
      async () => ["10.20.30.40"],
    )).resolves.toBe(true);
    await expect(isBlockedCaptureRequest(
      "https://public.example/",
      allowedOrigin,
      async () => ["93.184.216.34"],
    )).resolves.toBe(false);
  });

  it("rejects the IPv6 unspecified address before DNS resolution", async () => {
    await expect(isBlockedCaptureRequest(
      "http://[::]/",
      allowedOrigin,
      async () => {
        throw new Error("The literal address should not be resolved.");
      },
    )).resolves.toBe(true);
  });
});
