import { createHash } from "node:crypto";
import { copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { JSDOM } from "jsdom";
import { toJstDateString } from "../shared/date.ts";
import { INFRA_CONFIG } from "./config.ts";

export function expandSeedUrl(url: string, date: string) {
  const [year, month, day] = date.split("-");
  return url
    .replaceAll("{yyyy}", year)
    .replaceAll("{mm}", month)
    .replaceAll("{dd}", day)
    .replace(/\{yyyy([+-]1)\}/g, (_, offset) => String(Number(year) + Number(offset)));
}

export type SavedPage = { status: number; file?: string; finalUrl?: string; pdf?: boolean };
type Snapshot = { crawlDate: string; pages: Record<string, SavedPage> };

function savedFile(dir: string, file: string) {
  if (!/^[\w.-]+\.(?:html|xml)$/.test(file)) throw Error("不正な保存名");
  return join(dir, file);
}

export async function download(url: string, dir: string): Promise<SavedPage> {
  const response = await fetch(url, {
    headers: { "User-Agent": INFRA_CONFIG.CLIENT_USER_AGENT },
    signal: AbortSignal.timeout(60_000),
  });
  const { status, url: finalUrl } = response;
  const contentType = response.headers.get("content-type") ?? "";
  const pdf = /^application\/pdf/i.test(contentType);
  if (!response.ok || pdf) {
    await response.body?.cancel();
    if (!response.ok && ![401, 403, 404, 410].includes(status)) throw Error(`HTTP ${status}`);
    return { status, finalUrl, pdf };
  }
  const bytes = Buffer.from(await response.arrayBuffer());
  if (bytes.subarray(0, 5).toString() === "%PDF-") return { status, finalUrl, pdf: true };

  const head = bytes.subarray(0, 4096).toString("latin1");
  const charset =
    contentType.match(/charset=["']?([^;\s"']+)/i)?.[1] ??
    head.match(/(?:charset|<\?xml[^>]*encoding)\s*=\s*["']?([^\s"'/>;]+)/i)?.[1] ??
    "utf-8";
  const text = new TextDecoder(charset).decode(bytes);
  const extension =
    /xml/i.test(contentType) || /^\s*<(?:\?xml|rss|feed|rdf:RDF)/i.test(text) ? "xml" : "html";
  const file = createHash("sha256").update(url).digest("hex") + "." + extension;
  await writeFile(join(dir, file), text);
  return { status, finalUrl, file };
}

// 保存した日付も再利用する。日付の展開・年の補完・未来日の判定を再現できる。
export async function openPages(dir: string, live: boolean, maxRequests = Infinity) {
  const path = join(dir, "pages.json");
  let snapshot: Snapshot;
  try {
    snapshot = JSON.parse(await readFile(path, "utf8"));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    snapshot = { crawlDate: toJstDateString(new Date()), pages: {} };
  }
  let lastRequest = 0;
  let requests = 0;
  async function get(input: string) {
    const parsed = new URL(input);
    if (!["http:", "https:"].includes(parsed.protocol)) throw Error("HTTP(S) の URL が必要です");
    parsed.hash = "";
    const url = parsed.href;
    let saved = snapshot.pages[url];
    if (!saved) {
      if (!live) throw Error(`未保存の URL（オフライン）: ${url}`);
      if (requests >= maxRequests) throw Error(`取得の上限（${maxRequests}回）: ${url}`);
      requests++;
      await mkdir(dir, { recursive: true });
      await delay(Math.max(0, lastRequest + 1000 - Date.now()));
      lastRequest = Date.now();
      saved = await download(url, dir);
      snapshot.pages[url] = saved;
      await writeFile(path, JSON.stringify(snapshot, null, 2) + "\n");
    }
    return {
      ...saved,
      url: saved.finalUrl ?? url,
      text: saved.file ? await readFile(savedFile(dir, saved.file), "utf8") : "",
    };
  }
  // 保存済みレスポンスを優先。未取得の拡張子は候補を選ぶための手掛かりに限る。
  async function savedKind(input: string) {
    const url = new URL(input);
    url.hash = "";
    const saved = snapshot.pages[url.href];
    if (!saved) return /\.pdf$/i.test(url.pathname) ? "pdfHint" : "unknown";
    if (saved.status !== 200) return "unknown";
    if (saved.pdf) return "pdf";
    if (saved.file?.endsWith(".html")) return "html";
    // XML 宣言のある XHTML は保存名が .xml になる。RSS/Atom と区別する。
    if (saved.file?.endsWith(".xml")) {
      const { text } = await get(url.href);
      if (/^\s*(?:<\?xml[^>]*>\s*)?(?:<!doctype\s+html[^>]*>\s*)?<html(?:\s|>)/i.test(text))
        return "html";
    }
    return "unknown";
  }
  // 本調査への引き渡しには対象の一覧と見本だけを含める。未保存のURLは取得しない。
  async function copySaved(urls: string[], destination: string) {
    const subset: Snapshot = { crawlDate: snapshot.crawlDate, pages: {} };
    await mkdir(destination, { recursive: true });
    for (const input of urls) {
      const parsed = new URL(input);
      parsed.hash = "";
      const url = parsed.href;
      const saved = snapshot.pages[url];
      if (!saved || subset.pages[url]) continue;
      if (saved.file) {
        await copyFile(savedFile(dir, saved.file), join(destination, saved.file));
      }
      subset.pages[url] = saved;
    }
    await writeFile(join(destination, "pages.json"), JSON.stringify(subset, null, 2) + "\n");
    return Object.keys(subset.pages);
  }
  return { crawlDate: snapshot.crawlDate, get, savedKind, copySaved };
}
export type Pages = Pick<Awaited<ReturnType<typeof openPages>>, "get" | "crawlDate">;

export async function fetchPage(context: Pages, url: string, target: "feed" | "list" | "detail") {
  const saved = await context.get(url);
  if ([401, 403, 404, 410].includes(saved.status)) {
    return { kind: "skipped", status: saved.status } as const;
  }
  if (!(saved.status >= 200 && saved.status < 300)) throw Error(`HTTP ${saved.status}`);
  if (saved.pdf) return { kind: "pdf" } as const;
  if (target === "feed") return { kind: "text", text: saved.text, url: saved.url } as const;
  // JavaScript の実行・サブリソース取得は無効。節や除外の処理が別の見本に影響しないよう毎回解析する。
  const page = new JSDOM(saved.text, { url: saved.url }).window.document;
  return { kind: "html", page } as const;
}
