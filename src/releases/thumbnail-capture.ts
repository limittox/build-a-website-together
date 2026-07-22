import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { chromium, type Browser } from "playwright";
import { isReleaseId } from "./release-catalog.js";

export interface ThumbnailCapture {
  capture(releaseId: string): Promise<Buffer>;
  close(): Promise<void>;
}

export interface PlaywrightThumbnailCaptureOptions {
  sitePort: number;
  historyDomain: string;
  timeoutMs?: number;
}

export type ResolveHostname = (hostname: string) => Promise<string[]>;

const NETWORK_PROTOCOLS = new Set(["http:", "https:", "ws:", "wss:"]);

function hostname(url: URL): string {
  return url.hostname
    .toLowerCase()
    .replace(/^\[|\]$/gu, "")
    .replace(/\.$/u, "");
}

function ipv4Parts(address: string): number[] | undefined {
  const parts = address.split(".");
  if (parts.length !== 4 || parts.some((part) => !/^\d+$/u.test(part))) {
    return undefined;
  }
  const values = parts.map((part) => Number(part));
  return values.every((part) => Number.isInteger(part) && part >= 0 && part <= 255)
    ? values
    : undefined;
}

function isBlockedIpv4(address: string): boolean {
  const parts = ipv4Parts(address);
  if (!parts) return false;
  const [first, second] = parts;
  if (first === undefined || second === undefined) return false;

  return first === 0 ||
    first === 10 ||
    first === 127 ||
    (first === 100 && second >= 64 && second <= 127) ||
    (first === 169 && second === 254) ||
    (first === 172 && second >= 16 && second <= 31) ||
    (first === 192 && second === 168);
}

function ipv6Parts(address: string): number[] | undefined {
  const embeddedIpv4 = address.match(/^(.*:)(\d+\.\d+\.\d+\.\d+)$/u);
  let normalized = address;
  if (embeddedIpv4) {
    const ipv4 = ipv4Parts(embeddedIpv4[2]!);
    if (!ipv4) return undefined;
    normalized = `${embeddedIpv4[1]}${((ipv4[0]! << 8) | ipv4[1]!).toString(16)}:${((ipv4[2]! << 8) | ipv4[3]!).toString(16)}`;
  }

  const sections = normalized.split("::");
  if (sections.length > 2) return undefined;
  const left = sections[0] ? sections[0]!.split(":") : [];
  const right = sections[1] ? sections[1]!.split(":") : [];
  if (left.some((part) => !/^[0-9a-f]{1,4}$/iu.test(part)) ||
      right.some((part) => !/^[0-9a-f]{1,4}$/iu.test(part))) {
    return undefined;
  }

  if (sections.length === 1) {
    return left.length === 8 ? left.map((part) => Number.parseInt(part, 16)) : undefined;
  }
  if (left.length + right.length >= 8) return undefined;
  return [
    ...left.map((part) => Number.parseInt(part, 16)),
    ...Array<number>(8 - left.length - right.length).fill(0),
    ...right.map((part) => Number.parseInt(part, 16)),
  ];
}

function isBlockedIpv6(address: string): boolean {
  const parts = ipv6Parts(address);
  if (!parts || parts.length !== 8) return false;
  if (parts.every((part) => part === 0) ||
      (parts.slice(0, 7).every((part) => part === 0) && parts[7] === 1)) {
    return true;
  }
  if ((parts[0]! & 0xfe00) === 0xfc00 || (parts[0]! & 0xffc0) === 0xfe80) {
    return true;
  }
  if (parts.slice(0, 5).every((part) => part === 0) && parts[5] === 0xffff) {
    return isBlockedIpv4([
      parts[6]! >> 8,
      parts[6]! & 0xff,
      parts[7]! >> 8,
      parts[7]! & 0xff,
    ].join("."));
  }
  return false;
}

function isBlockedLiteralAddress(address: string): boolean {
  const normalized = address.replace(/^\[|\]$/gu, "").toLowerCase();
  if (isIP(normalized) === 4) return isBlockedIpv4(normalized);
  if (isIP(normalized) === 6) return isBlockedIpv6(normalized);
  return false;
}

function isBlockedResolvedAddress(address: string): boolean {
  const normalized = address.replace(/^\[|\]$/gu, "").toLowerCase();
  if (isIP(normalized) !== 0) return isBlockedLiteralAddress(normalized);
  return true;
}

function isKnownBlockedHostname(value: string): boolean {
  return value === "localhost" ||
    value.endsWith(".localhost") ||
    value === "metadata.google.internal";
}

function isAllowedNonNetworkProtocol(protocol: string): boolean {
  return protocol === "data:" || protocol === "blob:";
}

export function isBlockedCaptureUrl(raw: string, allowedOrigin: string): boolean {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return true;
  }

  if (isAllowedNonNetworkProtocol(url.protocol)) return false;
  if (!NETWORK_PROTOCOLS.has(url.protocol)) return true;
  if (url.origin === allowedOrigin) return false;

  const destination = hostname(url);
  return isKnownBlockedHostname(destination) || isBlockedLiteralAddress(destination);
}

async function resolveHostname(host: string): Promise<string[]> {
  return (await lookup(host, { all: true, verbatim: true })).map(
    (result) => result.address,
  );
}

export async function isBlockedCaptureRequest(
  raw: string,
  allowedOrigin: string,
  resolve: ResolveHostname = resolveHostname,
): Promise<boolean> {
  if (isBlockedCaptureUrl(raw, allowedOrigin)) return true;

  const url = new URL(raw);
  if (isAllowedNonNetworkProtocol(url.protocol) || url.origin === allowedOrigin) {
    return false;
  }

  const destination = hostname(url);
  if (isIP(destination) !== 0) return false;
  try {
    return (await resolve(destination)).some(isBlockedResolvedAddress);
  } catch {
    return true;
  }
}

export class PlaywrightThumbnailCapture implements ThumbnailCapture {
  readonly #options: PlaywrightThumbnailCaptureOptions;
  readonly #allowedOrigin: string;
  #browser: Browser | undefined;
  #launching: Promise<Browser> | undefined;
  #closed = false;
  #closePromise: Promise<void> | undefined;

  constructor(options: PlaywrightThumbnailCaptureOptions) {
    this.#options = options;
    this.#allowedOrigin = `http://127.0.0.1:${options.sitePort}`;
  }

  async capture(releaseId: string): Promise<Buffer> {
    if (!isReleaseId(releaseId)) {
      throw new Error("Thumbnail capture requires a valid release ID.");
    }
    const browser = await this.#getBrowser();
    const context = await browser.newContext({
      viewport: { width: 960, height: 600 },
      deviceScaleFactor: 1,
      acceptDownloads: false,
    });
    const resolutions = new Map<string, Promise<string[]>>();
    const resolve = (host: string): Promise<string[]> => {
      let result = resolutions.get(host);
      if (!result) {
        result = resolveHostname(host);
        resolutions.set(host, result);
      }
      return result;
    };

    try {
      await context.route("**/*", async (route) => {
        const url = new URL(route.request().url());
        if (await isBlockedCaptureRequest(url.toString(), this.#allowedOrigin, resolve)) {
          await route.abort("blockedbyclient");
          return;
        }
        if (url.origin === this.#allowedOrigin) {
          await route.continue({
            headers: { ...route.request().headers(), host: this.#options.historyDomain },
          });
          return;
        }
        await route.continue();
      });
      await context.routeWebSocket(/.*/, async (route) => {
        if (await isBlockedCaptureRequest(route.url(), this.#allowedOrigin, resolve)) {
          await route.close({ code: 1008, reason: "Blocked destination" });
          return;
        }
        route.connectToServer();
      });
      const page = await context.newPage();
      page.on("dialog", (dialog) => void dialog.dismiss());
      await page.goto(
        `${this.#allowedOrigin}/?release=${encodeURIComponent(releaseId)}`,
        {
          waitUntil: "domcontentloaded",
          timeout: this.#options.timeoutMs ?? 10_000,
        },
      );
      await page.waitForTimeout(1_000);
      return await page.screenshot({
        type: "jpeg",
        quality: 76,
        fullPage: false,
      });
    } finally {
      await context.close();
    }
  }

  close(): Promise<void> {
    if (!this.#closePromise) this.#closePromise = this.#close();
    return this.#closePromise;
  }

  async #getBrowser(): Promise<Browser> {
    if (this.#closed) throw new Error("Thumbnail capture is closed.");
    if (this.#browser?.isConnected()) return this.#browser;
    this.#browser = undefined;

    if (!this.#launching) {
      this.#launching = chromium.launch({
        headless: true,
        chromiumSandbox: true,
      }).then(async (browser) => {
        browser.on("disconnected", () => {
          if (this.#browser === browser) this.#browser = undefined;
        });
        if (this.#closed) {
          await browser.close();
          throw new Error("Thumbnail capture is closed.");
        }
        this.#browser = browser;
        return browser;
      }).finally(() => {
        this.#launching = undefined;
      });
    }
    return this.#launching;
  }

  async #close(): Promise<void> {
    this.#closed = true;
    await this.#launching?.catch(() => undefined);
    const browser = this.#browser;
    this.#browser = undefined;
    await browser?.close();
  }
}
