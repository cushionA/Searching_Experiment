// Scrapinghub の記事ページからメニューだけを借り、正解が既知の一覧と競合させる。
// 推定器には生成したページ1枚と日付だけを渡す。正解 URL は採点にだけ使用する。
import { readFileSync, writeFileSync, mkdirSync, mkdtempSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { resolve } from "node:path";
import { JSDOM, VirtualConsole } from "jsdom";
import { RESULTS_DIR } from "../survey/results.ts";
import { resolveHttpUrl } from "../src/items.ts";
import { textOf } from "./dom.ts";
import { probeList } from "./list-probe.ts";
import { extractListItems } from "../src/selectors.ts";
import type { CrawlSite } from "../shared/crawl-site.ts";

const dir = process.argv[2];
if (!dir) throw Error("npm run survey:menus -- <article-extraction-benchmark の場所>");
const data: Record<string, { url: string }> = JSON.parse(
  readFileSync(resolve(dir, "ground-truth.json"), "utf8"),
);
const crawlDate = "2026-12-01";
const pageUrl = "https://example.org/news/";
const articles = [
  "中央図書館の開館時間を延長します",
  "河川敷の野鳥観察会の参加者募集",
  "家庭用の廃食油の回収場所を追加しました",
  "駅前の通行ルート変更のお知らせ",
  "市民農園の来年度の利用者を募集します",
  "年末年始のごみ収集予定について",
];
const short = ["公募", "お知らせ", "記者発表", "新着情報", "会議資料", "採用案内"];

function getMenu(page: Document) {
  const blocks = [...page.querySelectorAll("header,nav,[role=navigation]")];
  // 最大のメニューを選ぶ。ヘッダーとその中の nav は重複させない。
  const menus = blocks.map((block) => {
    const links = new Map<string, string>();
    for (const a of block.querySelectorAll("a[href]")) {
      const url = resolveHttpUrl(a.getAttribute("href"), page.baseURI);
      if (url && textOf(a) && url.split("#")[0] !== page.URL.split("#")[0])
        links.set(url, textOf(a));
    }
    return { labels: [...links.values()], urls: [...links.keys()], html: block.outerHTML };
  });
  return menus
    .filter((m) => m.labels.length >= 5)
    .sort((a, b) => b.labels.length - a.labels.length)[0];
}
const conditions = ["original", "dated", "undated", "mixed", "short", "menuOnly"] as const;
type Condition = (typeof conditions)[number];
function trial(menu: { labels: string[]; html: string }, condition: Condition) {
  const dom = new JSDOM("<!doctype html><body></body>", {
    url: pageUrl,
    virtualConsole: new VirtualConsole(),
  });
  const page = dom.window.document;
  const gold = new Set<string>();
  // どちらも同じ深さ・同じ桁数の URL と同じ行構造にする。
  function append(labels: string[], id: string, offset: number, dated: boolean, positive: boolean) {
    const ul = page.createElement("ul");
    ul.id = id;
    for (const [i, label] of labels.entries()) {
      const li = page.createElement("li");
      if (dated) {
        const time = page.createElement("time");
        time.textContent = "2026-11-" + (29 - i);
        li.append(time);
      }
      const a = page.createElement("a");
      a.href = pageUrl + (offset + i);
      a.textContent = label;
      if (positive) gold.add(a.href);
      li.append(a);
      ul.append(li);
    }
    page.body.append(ul);
  }
  if (condition === "original") page.body.innerHTML = menu.html;
  else append(menu.labels, "block-a", 10000, false, false);
  if (condition !== "menuOnly") {
    const labels =
      condition === "mixed"
        ? articles.map((s, i) => (i < 2 ? short[i] : s))
        : condition === "short"
          ? short
          : articles;
    append(labels, "block-b", 20000, condition === "dated" || condition === "original", true);
  }
  function evaluate(mode: "repeat" | "context") {
    const { list, reason } = probeList(page, crawlDate, mode);
    if (!list) return { outcome: "hold", reason };
    const site: CrawlSite = {
      code: "C-001",
      name: "fixture",
      url: pageUrl,
      publisherOrder: 1,
      isEnabled: true,
      browser: "axios",
      proxy: "none",
      seeds: [{ url: pageUrl, format: "html" }],
      list,
      detail: { title: "h1" },
    };
    const { items } = extractListItems({ page, pageUrl, site, crawlDate });
    const exact =
      gold.size > 0 && items.length === gold.size && items.every((item) => gold.has(item.url));
    return { outcome: exact ? "exact" : "wrong", selector: list.item };
  }
  const result = { condition, repeat: evaluate("repeat"), context: evaluate("context") };
  dom.window.close();
  return result;
}
// 別ページでも同じリンクが並ぶかを、合成前のページ同士で独立に確認する。
const byHost = new Map<string, { id: string; urls: string[]; all: Set<string> }[]>();
const runs: { host: string; id: string; links: number; trials: ReturnType<typeof trial>[] }[] = [];
for (const id of Object.keys(data).sort()) {
  if (!/^[a-f0-9]{64}$/.test(id)) throw Error("invalid id");
  const { url } = data[id];
  const host = new URL(url).hostname;

  const dom = new JSDOM(
    gunzipSync(readFileSync(resolve(dir, "html", id + ".html.gz"))).toString("utf8"),
    { url, virtualConsole: new VirtualConsole() },
  );
  const menu = getMenu(dom.window.document);
  const all = new Set<string>();
  for (const a of dom.window.document.querySelectorAll("a[href]")) {
    const href = resolveHttpUrl(a.getAttribute("href"), dom.window.document.baseURI);
    if (href) all.add(href);
  }
  dom.window.close();
  const pages = byHost.get(host) ?? [];
  const tested = pages.some((p) => p.urls.length > 0);
  pages.push({ id, urls: menu?.urls ?? [], all });
  byHost.set(host, pages);
  if (!menu || tested) continue;
  runs.push({ host, id, links: menu.labels.length, trials: conditions.map((c) => trial(menu, c)) });
}
const summary = conditions.flatMap((condition, i) =>
  (["repeat", "context"] as const).map((mode) => {
    const results = runs.map((r) => r.trials[i][mode].outcome);
    const count = (s: string) => results.filter((x) => x === s).length;
    return {
      condition,
      mode,
      n: results.length,
      exact: count("exact"),
      wrong: count("wrong"),
      hold: count("hold"),
    };
  }),
);
const overlap = [];
for (const [host, pages] of byHost) {
  if (pages.length !== 2 || pages.some((p) => !p.urls.length)) continue;
  const fractions = pages.map(
    (p, i) => p.urls.filter((url) => pages[1 - i].all.has(url)).length / p.urls.length,
  );
  overlap.push({ host, fractions });
}
console.log(
  "両方向でメニューURLの8割以上が相手にもあるホスト",
  overlap.filter((pair) => Math.min(...pair.fractions) >= 0.8).length,
  "/",
  overlap.length,
);
mkdirSync(RESULTS_DIR, { recursive: true });
const path = resolve(mkdtempSync(resolve(RESULTS_DIR, "menus-")), "scores.json");
writeFileSync(path, JSON.stringify({ summary, overlap, runs }, null, 2) + "\n");
console.table(summary);
console.log(path);
