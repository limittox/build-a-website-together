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
  return url.origin !== allowedOrigin;
}

export async function isBlockedCaptureRequest(
  raw: string,
  allowedOrigin: string,
  _resolve?: ResolveHostname,
): Promise<boolean> {
  return isBlockedCaptureUrl(raw, allowedOrigin);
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
      serviceWorkers: "block",
    });
    try {
      await context.route("**/*", async (route) => {
        const url = new URL(route.request().url());
        if (await isBlockedCaptureRequest(url.toString(), this.#allowedOrigin)) {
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
        if (await isBlockedCaptureRequest(route.url(), this.#allowedOrigin)) {
          await route.close({ code: 1008, reason: "Blocked destination" });
          return;
        }
        route.connectToServer();
      });
      const page = await context.newPage();
      context.on("page", (opened) => {
        if (opened !== page) void opened.close();
      });
      page.on("dialog", (dialog) => void dialog.dismiss());
      page.on("download", (download) => void download.cancel());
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
