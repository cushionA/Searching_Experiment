// Chromium で描画した HTML を保存する。JavaScript で一覧を描くサイト用。
// 画像・動画・フォントは取らない。保存形式は pages.ts と同じ（pages.json と URL のハッシュ名）。
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { toJstDateString } from "../shared/date.ts";
import { INFRA_CONFIG } from "./config.ts";
import type { Pages, SavedPage } from "./pages.ts";

export type Browser = { newContext(options: object): Promise<any>; close(): Promise<void> };

export async function launchBrowser(): Promise<Browser> {
  const require = createRequire(import.meta.url);
  let playwright;
  try {
    playwright = require("playwright");
  } catch {
    playwright = require(process.env.PLAYWRIGHT_MODULE ?? "/opt/node-tools/node_modules/playwright");
  }
  return playwright.chromium.launch();
}

export async function renderPage(browser: Browser, url: string, dir: string): Promise<SavedPage> {
  const context = await browser.newContext({
    userAgent: INFRA_CONFIG.CLIENT_USER_AGENT,
    locale: "ja-JP",
  });
  try {
    const page = await context.newPage();
    await page.route("**/*", (route: any) =>
      ["image", "media", "font"].includes(route.request().resourceType())
        ? route.abort()
        : route.continue(),
    );
    let response;
    try {
      response = await page.goto(url, { waitUntil: "domcontentloaded", timeout: 45_000 });
    } catch (error) {
      if (/Download is starting/i.test(String(error))) return { status: 200, finalUrl: url, pdf: true };
      throw error;
    }
    const status = response?.status() ?? 0;
    const finalUrl = page.url();
    if (status >= 400) return { status, finalUrl };
    if (/^application\/pdf/i.test(response?.headers()["content-type"] ?? ""))
      return { status, finalUrl, pdf: true };
    await page.waitForLoadState("networkidle", { timeout: 15_000 }).catch(() => {});
    const html: string = await page.content();
    const file = createHash("sha256").update(url).digest("hex") + ".html";
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, file), html);
    return { status, finalUrl, file };
  } finally {
    await context.close();
  }
}

// openPages と同じ使い方で、未保存のページを描画して保存する。同じ取得は繰り返さない。
export async function openRenderedPages(dir: string, browser: Browser, maxRequests = 10): Promise<Pages> {
  const path = join(dir, "pages.json");
  let snapshot: { crawlDate: string; pages: Record<string, SavedPage> };
  try {
    snapshot = JSON.parse(await readFile(path, "utf8"));
  } catch {
    snapshot = { crawlDate: toJstDateString(new Date()), pages: {} };
  }
  let requests = 0;
  let lastRequest = 0;
  async function get(input: string) {
    const parsed = new URL(input);
    parsed.hash = "";
    const url = parsed.href;
    let saved = snapshot.pages[url];
    if (!saved) {
      if (requests >= maxRequests) throw Error(`取得の上限（${maxRequests}回）: ${url}`);
      requests++;
      await delay(Math.max(0, lastRequest + 1000 - Date.now()));
      lastRequest = Date.now();
      saved = await renderPage(browser, url, dir);
      snapshot.pages[url] = saved;
      await mkdir(dir, { recursive: true });
      await writeFile(path, JSON.stringify(snapshot, null, 2) + "\n");
    }
    return {
      ...saved,
      url: saved.finalUrl ?? url,
      text: saved.file ? await readFile(join(dir, saved.file), "utf8") : "",
    };
  }
  return { crawlDate: snapshot.crawlDate, get };
}
