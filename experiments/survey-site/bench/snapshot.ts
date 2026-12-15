// 対象サイトのページを保存する。1サイトあたり最大10リクエスト、同じホストへは1秒以上あける。
// 使い方: node bench/snapshot.ts 準備ディレクトリ 出力先 [--only S-001,D-002] [--concurrency 6]
// 出力: 出力先/<code>/work/（pages.json と保存ページ。生成の入力）と fetch.json（取得の記録）。
// 動的サイトは Chromium で描画した HTML を work/ に、描画前の seed を work-static/ に置く。
// 回答の一覧セレクタで選んだ記事（gold-article）は採点用。生成側は保存の有無を一覧の選択に使わない。
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { parseArgs } from "node:util";
import { JSDOM } from "jsdom";
import { toJstDateString } from "../shared/date.ts";
import { INFRA_CONFIG } from "../src/config.ts";
import { download, expandSeedUrl, type SavedPage } from "../src/pages.ts";
import { probeList } from "../auto/list-probe.ts";
import { referenceUrls } from "../auto/reference.ts";
import { goldListUrls, type GoldResult } from "./gold.ts";
import type { Task } from "./prepare.ts";
import { parseRobots, robotsAllows } from "./robots.ts";

export const MAX_REQUESTS = 10;
const UA = INFRA_CONFIG.CLIENT_USER_AGENT;
type Role = "robots" | "seed" | "seed-static" | "reference" | "gold-article" | "candidate-article";
type Entry = Partial<SavedPage> & { url: string; role: Role; error?: string; skipped?: string };
type Snapshot = { crawlDate: string; pages: Record<string, SavedPage> };

export function toToolSeed(url: string) {
  return url.replace(/%%YYYY/g, "{yyyy}").replace(/%%MM/g, "{mm}").replace(/%%DD/g, "{dd}");
}

// 同じホストへの取得を直列にし、前の取得が終わってから1秒あける。
const chains = new Map<string, Promise<unknown>>();
function polite<T>(url: string, fn: () => Promise<T>): Promise<T> {
  const host = new URL(url).host;
  const run = (chains.get(host) ?? Promise.resolve()).then(fn);
  chains.set(
    host,
    run.catch(() => {}).then(() => delay(1000)),
  );
  return run;
}

type Browser = { newContext(options: object): Promise<any> };
async function launch(): Promise<{ browser: Browser; close(): Promise<void> }> {
  const require = createRequire(import.meta.url);
  let playwright;
  try {
    playwright = require("playwright");
  } catch {
    playwright = require(process.env.PLAYWRIGHT_MODULE ?? "/opt/node-tools/node_modules/playwright");
  }
  const browser = await playwright.chromium.launch();
  return { browser, close: () => browser.close() };
}

const fileOf = (url: string, ext: string) => createHash("sha256").update(url).digest("hex") + "." + ext;

async function render(browser: Browser, url: string, dir: string): Promise<SavedPage> {
  const context = await browser.newContext({ userAgent: UA, locale: "ja-JP" });
  try {
    const page = await context.newPage();
    // 画像・動画・フォントは取らない。描画に要るスクリプトと XHR だけを通す。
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
    const file = fileOf(url, "html");
    await writeFile(join(dir, file), html);
    return { status, finalUrl, file };
  } finally {
    await context.close();
  }
}

export async function snapshotSite(task: Task, gold: GoldResult, out: string, browser?: Browser) {
  const dynamic = task.rendering === "dynamic";
  const work = join(out, "work");
  const workStatic = join(out, "work-static");
  await mkdir(work, { recursive: true });
  if (dynamic) await mkdir(workStatic, { recursive: true });
  const crawlDate = toJstDateString(new Date());
  const snapshot: Snapshot = { crawlDate, pages: {} };
  const staticSnapshot: Snapshot = { crawlDate, pages: {} };
  const log: Entry[] = [];
  let requests = 0;
  const seedUrl = new URL(expandSeedUrl(toToolSeed(task.seed_url), crawlDate));
  seedUrl.hash = "";
  const seedHost = seedUrl.host;

  // robots.txt は seed のホストだけを読む（別ホストの記事は読まない分、取得を増やさない）。
  const robotsUrl = new URL("/robots.txt", seedUrl).href;
  let rules: ReturnType<typeof parseRobots> = [];
  requests++;
  try {
    const res = await polite(robotsUrl, () =>
      fetch(robotsUrl, { headers: { "User-Agent": UA }, signal: AbortSignal.timeout(20_000) }),
    );
    if (res.ok && !/html/i.test(res.headers.get("content-type") ?? ""))
      rules = parseRobots(await res.text());
    else await res.body?.cancel();
    log.push({ url: robotsUrl, role: "robots", status: res.status });
  } catch (error) {
    log.push({ url: robotsUrl, role: "robots", error: String(error).slice(0, 200) });
  }

  const reserve = (role: Role) => (role === "candidate-article" ? 1 : 0);
  async function save(url: string, role: Role, mode: "static" | "render" = dynamic ? "render" : "static") {
    const parsed = new URL(url);
    parsed.hash = "";
    url = parsed.href;
    const target = role === "seed-static" ? staticSnapshot : snapshot;
    if (target.pages[url]) return target.pages[url];
    if (requests >= MAX_REQUESTS - reserve(role)) {
      log.push({ url, role, skipped: "budget" });
      return;
    }
    if (parsed.host === seedHost && !robotsAllows(rules, url)) {
      log.push({ url, role, skipped: "robots" });
      return;
    }
    requests++;
    const pdfLike = /\.pdf$/i.test(parsed.pathname);
    try {
      const saved =
        mode === "render" && browser && !pdfLike
          ? await polite(url, () => render(browser, url, work))
          : await polite(url, () => download(url, role === "seed-static" ? workStatic : work));
      target.pages[url] = saved;
      log.push({ url, role, ...saved });
      return saved;
    } catch (error) {
      log.push({ url, role, error: String(error).slice(0, 200) });
    }
  }
  const documentOf = async (saved: SavedPage | undefined, dir: string) =>
    saved?.file && saved.status === 200
      ? new JSDOM(await readFile(join(dir, saved.file), "utf8"), { url: saved.finalUrl }).window
          .document
      : undefined;

  if (dynamic) await save(seedUrl.href, "seed-static", "static");
  const seed = await save(seedUrl.href, "seed");
  const page = await documentOf(seed, work);
  const summary: { seedStatus: number | null; goldListCount?: number; references?: unknown } = {
    seedStatus: seed?.status ?? null,
  };
  if (page) {
    const refs = referenceUrls(page);
    const refDocs: Document[] = [];
    for (const ref of refs) {
      const saved = await save(ref.url, "reference");
      const doc = await documentOf(saved, work);
      if (doc && new URL(doc.URL).origin === new URL(page.URL).origin && doc.URL !== page.URL)
        refDocs.push(doc);
    }
    const goldUrls = goldListUrls(page, gold);
    summary.goldListCount = goldUrls.length;
    summary.references = refs;
    for (const url of goldUrls.slice(0, dynamic ? 3 : 4)) await save(url, "gold-article");
    // 機械の一覧候補から、正解に含まれない先頭記事を補う（誤った一覧を選んだときの本文推定用）。
    const ranked: string[][] = [];
    for (const ref of [undefined, ...refDocs]) {
      try {
        const probe = probeList(page, crawlDate, "distinct", ref);
        probe.candidates.forEach((c, i) => (ranked[i] ??= []).push(...c.urls.slice(0, 1)));
      } catch {
        // 比較ページが同じ URL に戻った場合など
      }
    }
    const golden = new Set(goldUrls);
    for (const url of ranked.flat()) {
      if (golden.has(url) || snapshot.pages[url]) continue;
      if (requests >= MAX_REQUESTS - 1) break;
      await save(url, "candidate-article");
    }
    for (const doc of [page, ...refDocs]) doc.defaultView?.close();
  }
  await writeFile(join(work, "pages.json"), JSON.stringify(snapshot, null, 2) + "\n");
  if (dynamic)
    await writeFile(join(workStatic, "pages.json"), JSON.stringify(staticSnapshot, null, 2) + "\n");
  const record = { code: task.code, seedUrl: seedUrl.href, crawlDate, requests, ...summary, log };
  await writeFile(join(out, "fetch.json"), JSON.stringify(record, null, 1) + "\n");
  return record;
}

if (import.meta.main) {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: {
      only: { type: "string" },
      concurrency: { type: "string", default: "6" },
    },
  });
  const [prep, output] = positionals;
  if (!prep || !output) throw Error("node bench/snapshot.ts 準備ディレクトリ 出力先");
  let tasks: Task[] = JSON.parse(await readFile(join(prep, "tasks.json"), "utf8"));
  if (values.only) {
    const only = new Set(values.only.split(","));
    tasks = tasks.filter((t) => only.has(t.code));
  }
  const pending = tasks.filter((t) => !existsSync(join(output, t.code, "fetch.json")));
  const needsBrowser = pending.some((t) => t.rendering === "dynamic");
  const engine = needsBrowser ? await launch() : undefined;
  let index = 0;
  const started = Date.now();
  async function worker() {
    while (index < pending.length) {
      const task = pending[index++];
      const gold = JSON.parse(await readFile(join(prep, "gold", task.path, "result.json"), "utf8"));
      try {
        const r = await snapshotSite(task, gold, resolve(output, task.code), engine?.browser);
        console.log(
          JSON.stringify({
            code: task.code,
            requests: r.requests,
            seed: r.seedStatus,
            gold: r.goldListCount ?? null,
            sec: Math.round((Date.now() - started) / 1000),
          }),
        );
      } catch (error) {
        console.log(JSON.stringify({ code: task.code, error: String(error).slice(0, 200) }));
      }
    }
  }
  await Promise.all(Array.from({ length: Number(values.concurrency) }, worker));
  await engine?.close();
}
