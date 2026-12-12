import { expect, it } from "vitest";
import { documentOf } from "./dom.ts";
import { inferListMetadata } from "./list-metadata.ts";
import { extractRows } from "../src/selectors.ts";
import type { CrawlList } from "../shared/crawl-site.ts";

function infer(
  render: (n: number) => string,
  list: CrawlList = { articleLink: "#news > li > a[href]" },
) {
  const page = documentOf({
    url: "https://example.org/news/",
    html: '<ul id="news">' + [1, 2, 3].map((n) => "<li>" + render(n) + "</li>").join("") + "</ul>",
  });
  try {
    const date = "2026-12-01";
    const enriched = inferListMetadata(page, list, date);
    const { items } = extractRows(page, enriched, date);
    expect(items.map((i) => i.url)).toEqual(extractRows(page, list, date).items.map((i) => i.url));
    return { enriched, items };
  } finally {
    page.defaultView?.close();
  }
}

it("リンクの外にある公示日と内側の題名を選び、締切日とカテゴリは除く", () => {
  const result = infer(
    (n) => `<div>公示日：令和8年10月${n}日</div><div>受付締切日：2026年11月15日</div>
  <a href="${n}"><span>カテゴリ</span><span class="title">記事${n}</span></a>`,
  );
  expect(result.items.map((i) => i.siteDate)).toEqual(["2026-10-01", "2026-10-02", "2026-10-03"]);
  expect(result.items.map((i) => i.listTitleNorm)).toEqual(["記事1", "記事2", "記事3"]);
});

it("カードのtimeと見出しだけを読み、ページ送りを維持する", () => {
  const result = infer(
    (n) =>
      `<a href="${n}"><time datetime="2026-09-0${n}">9月${n}日</time><h2>発表${n}</h2><span>分類</span></a>`,
    { articleLink: "#news li a", nextPage: "a.next" },
  );
  expect(result.enriched).toMatchObject({ date: "time", title: "h2", nextPage: "a.next" });
});

it("題名中の施行日と競合する複数の日付は保留する", () => {
  for (const extra of [
    "",
    "<time>2026/10/01</time><time>2026/11/01</time>",
    "<span>締切日 2026/11/01</span>",
    "申込期限：<time>2026/11/01</time>",
  ]) {
    const result = infer((n) => extra + `<a href="${n}">制度${n}が2026年10月1日に施行</a>`);
    expect(result.enriched).toEqual({ articleLink: "#news > li > a[href]" });
  }
});

it("記事ごとに繰り返される号数直後の日付を使う", () => {
  const result = infer(
    (n) => `<a href="${n}">2025年4月1日以降の制度 第${n}号［令和8年9月${n}日］（PDF 5KB）</a>`,
  );
  expect(result.enriched.dateLast).toBe(true);
  expect(result.items[1].siteDate).toBe("2026-09-02");
});

it("複数記事がある親まで広げない", () => {
  const result = infer(
    (n) => `<time>2026-11-0${n}</time><a href="${n}">資料</a><a href="b${n}">別資料</a>`,
  );
  expect(result.enriched.date).toBeUndefined();
  expect(result.items).toHaveLength(6);
});
