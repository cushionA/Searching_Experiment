import { execFile } from "node:child_process";
import { createServer } from "node:http";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { promisify } from "node:util";
import { JSDOM } from "jsdom";
import { describe, expect, it } from "vitest";
import type { CrawlList, CrawlSite } from "../shared/crawl-site.ts";
import { extractFeedItems } from "../src/feed.ts";
import { expandSeedUrl, fetchPage, openPages } from "../src/pages.ts";
import { extractArticle, extractListItems } from "../src/selectors.ts";
import { judgeSite } from "./judge.ts";
import { observeSite } from "./observe.ts";
import { loadChecks, loadSiteDef } from "./results.ts";

const fixture = resolve(import.meta.dirname, "../fixtures/news");
const { site } = await loadSiteDef(resolve(fixture, "site.json"));
if (!site) throw Error("見本の定義が不正です");
const base: CrawlSite = site;
const options = { samplesPerSeed: 3, feedUrls: [], listUrls: [] };
const crawlDate = "2026-12-01";
const pageUrl = "https://city.example/page";

function input(html: string, list: CrawlList) {
  const page = new JSDOM(html, { url: pageUrl }).window.document;
  return { page, pageUrl, site: { ...base, list }, crawlDate };
}

describe("保存ページによる比較", () => {
  it("旧形式の定義、日付展開、重複除去、PDF、フィード照合、セレクタ修正", async () => {
    const context = await openPages(resolve(fixture, "work"), false);
    expect(context.crawlDate).toBe(crawlDate);
    expect(base.isEnabled).toBe(true);
    expect(expandSeedUrl("{yyyy-1}/{yyyy+1}/{mm}/{dd}", crawlDate)).toBe("2025/2027/12/01");
    async function check(site: CrawlSite) {
      const observation = await observeSite({ site, context, crawlDate, options });
      return { observation, ...judgeSite({ site, observation }) };
    }
    const before = await check({ ...base, detail: { title: ".headline", body: [".contents"] } });
    expect(before.verdict).toBe("warn");
    expect(before.findings.map((f) => f.check)).toContain("article_body_short");
    const after = await check(base);
    expect(after.verdict).toBe("ok");
    expect(after.observation.seeds[0]).toMatchObject({ rows: 3, dropped: { duplicate: 1 } });
    expect(after.observation.articles.map((a) => a.outcome)).toEqual(["html", "pdf"]);
    expect(after.observation.articles[0]).toMatchObject({
      titleFromSelector: true,
      bodyHasTitle: false,
    });
    expect(after.observation.feedCandidates[0].items[0].siteDate).toBe("2026-11-25");
    expect(after.feedComparisons[0]).toMatchObject({ overlap: 2, gaps: [] });
    expect((await check({ ...base, list: { articleLink: ".missing" } })).verdict).toBe("ng");
  });

  it("保存した 403 と 500 を区別する", async () => {
    function response(status: number) {
      return fetchPage(
        { crawlDate, get: async () => ({ url: pageUrl, status, text: "" }) },
        pageUrl,
        "list",
      );
    }
    expect(await response(403)).toEqual({ kind: "skipped", status: 403 });
    await expect(response(500)).rejects.toThrow("HTTP 500");
  });

  it("行の外の日付、複数リンク、フラグメントと除外理由", () => {
    const { items, dropped } = extractListItems(
      input(
        '<dl><dt>令和8年11月1日</dt><dd><a href="#a">甲</a><a href="#b">乙</a><a href="/skip">外</a></dd><dd>無</dd></dl>',
        {
          item: "dd",
          articleLink: "a",
          allLinks: true,
          dateBefore: "dt",
          keepFragment: true,
          articleUrlPattern: "/page#",
        },
      ),
    );
    expect(items.map((x) => x.listTitleNorm)).toEqual(["甲", "乙"]);
    expect(items[1].siteDate).toBe("2026-11-01");
    expect(dropped).toEqual({ noLink: 1, patternMismatch: 1, duplicate: 0 });
  });

  it("指定した節だけから記事を抽出する", () => {
    const data = input('<h2 id="a">甲</h2>本文<h2 id="b">乙</h2>別の本文', {});
    data.site.detail = { title: "h2", fragmentSection: true, exclude: ["h2"] };
    expect(extractArticle({ ...data, pageUrl: pageUrl + "#a" })).toMatchObject({
      title: "甲",
      body: "本文",
    });
  });

  it("行自体を記事にし、日付を比較用タイトルに加える", () => {
    const { items } = extractListItems(
      input("<h3>募集</h3><time>令和8年10月1日</time>説明<h3>募集</h3><time>令和8年9月1日</time>", {
        item: "h3",
        title: "h3",
        date: "time",
        rowAsArticle: true,
      }),
    );
    expect(items.map((x) => x.listTitleNorm)).toEqual(["2026-10-01 募集", "2026-09-01 募集"]);
    expect(items[0].article?.body).toContain("説明");
  });

  it.each([
    '<feed xmlns="http://www.w3.org/2005/Atom"><entry><link rel="self" href="/bad"/><link href="/post"/><updated>2026-11-01T16:00:00Z</updated></entry></feed>',
    '<rdf:RDF xmlns:rdf="urn:rdf" xmlns:dc="urn:dc"><item><link>/post</link><dc:date>2026-11-01T16:00:00Z</dc:date></item></rdf:RDF>',
  ])("Atom と RSS 1.0 で時差を反映する %#", (xml) => {
    const items = extractFeedItems({ xml, feedUrl: pageUrl, site: base, crawlDate });
    expect(items[0]).toMatchObject({ url: "https://city.example/post", siteDate: "2026-11-02" });
  });
});

it("CLI は保存した URL を再取得せず、既定では未保存 URL にも接続しない", async () => {
  const hits: string[] = [];
  const server = createServer((req, res) => {
    hits.push(req.url!);
    res.end(
      req.url === "/"
        ? '<a href="/post">記事</a>'
        : "<h1>記事</h1><article>" + "文".repeat(210) + "</article>",
    );
  });
  const dir = await mkdtemp(resolve(tmpdir(), "survey-site-"));
  try {
    await new Promise<void>((ready) => server.listen(0, "127.0.0.1", ready));
    const address = server.address();
    if (!address || typeof address === "string") throw Error("ローカル HTTP サーバーの起動失敗");
    const url = `http://127.0.0.1:${address.port}/`;
    async function run(script: string, ...args: string[]) {
      const { stdout } = await promisify(execFile)(
        process.execPath,
        [resolve(import.meta.dirname, script), base.code, ...args],
        { env: { ...process.env, SURVEY_RESULTS_DIR: dir } },
      );
      return JSON.parse(stdout);
    }
    await run("save.ts", url);
    const path = resolve(dir, base.code, "site.json");
    const def = { ...base, list: { articleLink: "a" }, seeds: [{ url, format: "html" }] };
    await writeFile(path, JSON.stringify(def));
    expect((await run("check-site.ts")).verdict).toBe("ng");
    expect(hits).toEqual(["/"]);
    expect((await run("check-site.ts", "--live")).verdict).toBe("warn");
    const report = resolve(dir, base.code, "checks.json");
    const live = await loadChecks(report);
    expect(live.observation?.articles[0].title).toBe("記事");
    await run("check-site.ts");
    expect((await loadChecks(report)).observation).toEqual(live.observation);
    await writeFile(path, JSON.stringify({ ...def, code: "G1-999" }));
    expect((await run("check-site.ts", "--live")).findings[0].check).toBe("definition_invalid");
    expect(hits).toEqual(["/", "/post"]);
  } finally {
    server.close();
    await rm(dir, { recursive: true, force: true });
  }
}, 30000);
