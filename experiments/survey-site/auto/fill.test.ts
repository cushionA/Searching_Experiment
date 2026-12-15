import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { looksLikeFeed } from "../src/feed.ts";
import { openPages } from "../src/pages.ts";
import { combineItemLink, splitTopLevelCommas, toResultJson } from "./convert.ts";
import { fillSite } from "./fill.ts";
import { referenceUrls } from "./reference.ts";
import { documentOf } from "./dom.ts";

let work: string;
beforeEach(async () => {
  work = await mkdtemp(join(tmpdir(), "fill-"));
  vi.stubGlobal(
    "fetch",
    vi.fn(() => {
      throw Error("通信禁止");
    }),
  );
});
afterEach(async () => {
  expect(fetch).not.toHaveBeenCalled();
  vi.unstubAllGlobals();
  await rm(work, { recursive: true, force: true });
});

const menu = `<header><ul class="global">
  <li><a href="/guide/child">子育て・教育に関する手続きの案内</a></li>
  <li><a href="/guide/resident">住民票の写しの取得方法について</a></li>
  <li><a href="/guide/tax">税金の納付方法について調べる</a></li>
  <li><a href="/guide/facility">公共施設の利用方法について調べる</a></li>
  <li><a href="/guide/garbage">ごみと資源の分別方法を調べる</a></li>
</ul></header>`;
const rows = (ids: number[]) =>
  ids
    .map(
      (id) =>
        `<li><time>2026-12-${String(20 - (id % 10)).padStart(2, "0")}</time> <a href="/news/${id}">${id}号 市内の催しと手続きのお知らせを掲載しました</a></li>`,
    )
    .join("");
const list = (ids: number[], next?: string) =>
  `<!doctype html><title>お知らせ</title>${menu}<main><ul class="news">${rows(ids)}</ul>${
    next ? `<div class="pagination"><a href="${next}" rel="next">次へ</a></div>` : ""
  }</main>`;
const article = (id: number) =>
  `<!doctype html><title>${id}号</title>${menu}<main><h1>${id}号 市内の催し</h1><time>2026-12-10</time><div class="body"><p>${"本文の段落です。市内の催しと手続きについて詳しく案内します。".repeat(8)}${id}</p><p>${"申し込みは窓口または電子申請で受け付けます。締め切りに注意してください。".repeat(5)}</p></div></main>`;

async function save(pages: Record<string, string>) {
  const manifest: Record<string, { status: number; file: string }> = {};
  let i = 0;
  for (const [url, html] of Object.entries(pages)) {
    const file = `p${i++}.html`;
    await writeFile(join(work, file), html);
    manifest[url] = { status: 200, file };
  }
  await writeFile(join(work, "pages.json"), JSON.stringify({ crawlDate: "2026-12-15", pages: manifest }));
}

it("2ページ目との差分で共通メニューを外し、保存済みの記事の有無に頼らず一覧を選ぶ", async () => {
  await save({
    "https://city.example/news/": list([109, 108, 107, 106, 105, 104], "/news/?page=2"),
    "https://city.example/news/?page=2": list([103, 102, 101, 100, 99, 98], "/news/?page=3"),
    "https://city.example/": `<!doctype html><title>トップ</title>${menu}<p>ようこそ</p>`,
    // メニューの先も保存しておく（保存の有無で一覧を選ばないことの確認）。
    "https://city.example/guide/child": article(1),
    "https://city.example/guide/resident": article(2),
    "https://city.example/guide/tax": article(3),
    "https://city.example/news/109": article(109),
    "https://city.example/news/108": article(108),
  });
  const pages = await openPages(work, false);
  const result = await fillSite({ code: "G1-001", seed: "https://city.example/news/", pages });
  expect(result.status).toBe("done");
  if (result.status === "aborted") return;
  expect(combineItemLink(result.site.list?.item, result.site.list?.articleLink)).toMatch(/news/);
  expect(result.site.list?.nextPage).toBeDefined();
  expect(result.samples).toEqual(["https://city.example/news/109", "https://city.example/news/108"]);
  expect(result.site.detail.title).toBeTruthy();
  const converted = toResultJson(result.site, {
    meta: { seed_url: "https://city.example/news/", site_name: "市" },
  });
  expect(converted.list_page.url).toBe("https://city.example/news/");
  expect(converted.detail_page.content.body?.length).toBeGreaterThan(0);
});

it("seed の取得結果で中断の種類を分ける", async () => {
  await writeFile(
    join(work, "pages.json"),
    JSON.stringify({ crawlDate: "2026-12-15", pages: { "https://a.example/": { status: 403 } } }),
  );
  const result = await fillSite({ code: "G1-001", seed: "https://a.example/", pages: await openPages(work, false) });
  expect(result).toMatchObject({ status: "aborted", category: "ACCESS_DENIED" });
});

it("比較ページは2ページ目、トップの順に選ぶ", () => {
  const page = documentOf({ url: "https://city.example/news/", html: list([1, 2, 3], "/news/?page=2") });
  expect(referenceUrls(page)).toEqual([
    { url: "https://city.example/news/?page=2", kind: "next" },
    { url: "https://city.example/", kind: "top" },
  ]);
  const top = documentOf({ url: "https://city.example/", html: list([1, 2, 3]) });
  expect(referenceUrls(top)[0]).toEqual({ url: "https://city.example/guide/child", kind: "menu" });
});

it("result.json の形にするとき、括弧と引用符の外のカンマで分ける", () => {
  expect(splitTopLevelCommas('a:is(.x, .y), b[title="1,2"]')).toEqual(['a:is(.x, .y)', 'b[title="1,2"]']);
  expect(combineItemLink(".news > li, .topics > li", "a[href]")).toBe(
    ".news > li a[href], .topics > li a[href]",
  );
  expect(combineItemLink(".news a", ":scope")).toBe(".news a");
});

it("フィード判定は先頭のコメントを飛ばし、コメントの多い HTML でも線形で終わる", () => {
  expect(looksLikeFeed('\uFEFF<?xml version="1.0"?>\n<?xml-stylesheet href="a"?><!-- c --><rss version="2.0">')).toBe(true);
  expect(looksLikeFeed("<!-- a --> <rdf:RDF>")).toBe(true);
  expect(looksLikeFeed("<!DOCTYPE html><html><feed>")).toBe(false);
  const html = "<!-- x -->".repeat(5000) + "<!-- open " + "<!-- y -->".repeat(5000);
  const start = performance.now();
  expect(looksLikeFeed(html)).toBe(false);
  expect(performance.now() - start).toBeLessThan(500);
});
