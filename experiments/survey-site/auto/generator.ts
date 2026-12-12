import { copyFile, mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import type { CrawlSite } from "../shared/crawl-site.ts";
import { expandSeedUrl, openPages } from "../src/pages.ts";
import { extractListItems } from "../src/selectors.ts";
import { extractFeedItems } from "../src/feed.ts";
import { loadSiteDef, SURVEY_SITE_CODE_PATTERN } from "../survey/results.ts";
import { judgeSite } from "../survey/judge.ts";
import { observeSite } from "../survey/observe.ts";
import { learnDetail, type Template } from "./detail.ts";
import { documentOf, type Sample } from "./dom.ts";
import { probeList } from "./list-probe.ts";
import { inferList } from "./list.ts";
import { listReport } from "./ml/list-report.ts";

type Options = {
  code: string;
  seed: string;
  work: string;
  output: string;
  name?: string;
  previous?: Template;
  reference?: string;
  limit?: number;
};

export async function saveJson(path: string, value: unknown) {
  await writeFile(path, JSON.stringify(value, null, 2) + "\n");
}

export async function generate({
  code,
  seed,
  work,
  output,
  name,
  previous,
  reference,
  limit = 5,
}: Options) {
  if (!SURVEY_SITE_CODE_PATTERN.test(code)) throw Error("サイトコードは G1-001 または C-001 形式");
  if (!Number.isInteger(limit) || limit < 1 || limit > 20) throw Error("記事数は1〜20件");
  const pages = await openPages(work, false);
  const { crawlDate } = pages;
  const manifest = JSON.parse(await readFile(resolve(work, "pages.json"), "utf8"));
  const savedUrls = new Set(Object.keys(manifest.pages));
  const seedPage = await pages.get(expandSeedUrl(seed, crawlDate));
  if (seedPage.status !== 200 || seedPage.pdf) throw Error("一覧を読み取れません");
  const url = new URL(seedPage.url);
  const rss = /^\s*(?:<\?xml[^>]*>\s*)?(?:<!--[\s\S]*?-->\s*)*<(?:rss|rdf:RDF|feed)\b/i.test(
    seedPage.text,
  );
  const site: CrawlSite = {
    code,
    name: name ?? url.hostname,
    url: url.origin + "/",
    publisherOrder: 1,
    isEnabled: true,
    browser: "axios",
    proxy: "internal",
    seeds: [{ url: seed, format: rss ? "rss" : "html" }],
    detail: { title: "h1" },
  };
  let comparisonReport: Awaited<ReturnType<typeof listReport>> | { error: string } | undefined;
  let listProbe: ReturnType<typeof probeList> | undefined;
  if (reference !== undefined && rss) throw Error("比較ページの指定は HTML 一覧のみ対応しています");
  async function readItems() {
    if (rss) return extractFeedItems({ xml: seedPage.text, feedUrl: url.href, site, crawlDate });
    const page = documentOf({ url: url.href, html: seedPage.text });
    let comparison: Document | undefined;
    try {
      if (reference !== undefined) {
        const ref = await pages.get(expandSeedUrl(reference, crawlDate));
        if (ref.status !== 200 || ref.pdf || !ref.text) throw Error("比較ページを読み取れません");
        comparison = documentOf({ url: ref.url, html: ref.text });
        listProbe = probeList(page, crawlDate, "distinct", comparison);
        if (!listProbe.list) throw Error("一覧を保留: " + listProbe.reason);
        site.list = listProbe.list;
      } else site.list = inferList(page, savedUrls, crawlDate);
      const { items } = extractListItems({ page, pageUrl: url.href, site, crawlDate });
      // 生成に採用した記事から順位を決めると循環するので、一覧だけで比較する。
      try {
        comparisonReport = await listReport(page, pages, [], items);
      } catch (error) {
        comparisonReport = { error: error instanceof Error ? error.message : String(error) };
      }
      return items;
    } finally {
      comparison?.defaultView?.close();
      page.defaultView?.close();
    }
  }
  const items = await readItems();
  const samples: Sample[] = [];
  const used = new Set<string>();
  for (const item of items) {
    const article = new URL(item.url);
    article.hash = "";
    if (!savedUrls.has(article.href) || article.href === url.href) continue;
    const saved = await pages.get(article.href);
    if (saved.pdf || saved.status !== 200 || !saved.text || used.has(saved.url)) continue;
    used.add(saved.url);
    samples.push({ url: saved.url, html: saved.text, listTitle: item.listTitleNorm });
    if (samples.length === limit) break;
  }
  const { template, ...report } = learnDetail(samples, previous);
  site.detail = template.detail;

  // 既存の定義も過去の実験も上書きしない。同じ入力で survey:check を再実行可能にする。
  await mkdir(output, { recursive: true });
  const root = await mkdtemp(resolve(output, "auto-"));
  const dir = resolve(root, code);
  await mkdir(dir);
  await saveJson(resolve(dir, "site.json"), site);
  const parsed = await loadSiteDef(resolve(dir, "site.json"));
  if (!parsed.site) throw Error(parsed.errors);
  const snapshots = resolve(dir, "work");
  await mkdir(snapshots);
  await saveJson(resolve(snapshots, "pages.json"), manifest);
  const files = new Set<string>();
  for (const url of savedUrls) {
    const file = manifest.pages[url].file;
    if (file && /^[\w.-]+\.(?:html|xml)$/.test(file)) files.add(file);
  }
  for (const file of files) await copyFile(resolve(work, file), resolve(snapshots, file));
  const context = await openPages(resolve(dir, "work"), false);
  const observation = await observeSite({
    site: parsed.site,
    context,
    crawlDate,
    options: { samplesPerSeed: 3, feedUrls: [], listUrls: [] },
  });
  const checks = {
    siteCode: code,
    proxy: null,
    crawlDate,
    observation,
    ...judgeSite({ site, observation }),
  };
  if (checks.verdict !== "ok") report.review.push("survey:check " + checks.verdict);
  await saveJson(resolve(dir, "checks.json"), checks);
  await saveJson(resolve(dir, "template.json"), template);
  const listComparison = comparisonReport ? "list-comparison.json" : undefined;
  if (comparisonReport && listComparison) {
    await saveJson(resolve(dir, listComparison), { seed, ...comparisonReport });
    if ("error" in comparisonReport)
      report.review.push("一覧候補の比較に失敗: " + comparisonReport.error);
  }
  await saveJson(resolve(dir, "generation.json"), {
    listComparison,
    ...report,
    reference,
    listProbe,
    samples: samples.map((s) => s.url),
  });
  return {
    root,
    dir,
    site,
    template,
    listComparison,
    verdict: checks.verdict,
    method: report.method,
    review: report.review,
  };
}
