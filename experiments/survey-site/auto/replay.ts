// 静的 HTML 一覧1件の再現実験。定義を開くのは全パターンの生成を終えた後だけ。
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { relative, resolve } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { siteForSeed, type CrawlSite } from "../shared/crawl-site.ts";
import { expandSeedUrl, openPages, type Pages } from "../src/pages.ts";
import { extractArticle, extractListItems } from "../src/selectors.ts";
import { judgeSite } from "../survey/judge.ts";
import { observeSite } from "../survey/observe.ts";
import { loadSiteDef, RESULTS_DIR } from "../survey/results.ts";
import { compact, documentOf } from "./dom.ts";
import { saveJson } from "./generator.ts";
import { htmlUrls, rebuild } from "./rebuild.ts";

async function mask(work: string, input: string, omit?: string) {
  const source = await openPages(work, false);
  const manifest = JSON.parse(await readFile(resolve(work, "pages.json"), "utf8"));
  const pages: Record<string, unknown> = {};
  await mkdir(input, { recursive: true });
  for (const url of Object.keys(manifest.pages).sort()) {
    if (url === omit) continue;
    const saved = await source.get(url);
    let file;
    if (saved.file) {
      const ext = saved.file.endsWith(".xml") ? ".xml" : ".html";
      file = createHash("sha256").update(url).digest("hex") + ext;
      await writeFile(resolve(input, file), saved.text);
    }
    pages[url] = { file, status: saved.status, pdf: saved.pdf, finalUrl: saved.finalUrl };
  }
  await saveJson(resolve(input, "pages.json"), { crawlDate: source.crawlDate, pages });
}

async function listing(context: Pages, site: CrawlSite) {
  const { crawlDate } = context;
  const seed = site.seeds[0].url;
  const url = expandSeedUrl(seed, crawlDate);
  const saved = await context.get(url);
  const page = documentOf({ url: saved.url, html: saved.text });
  const args = { page, pageUrl: saved.url, crawlDate, site: siteForSeed(site, seed) };
  try {
    const { items, nextPageUrl } = extractListItems(args);
    // 原本には触れず、DOM にだけ別のリストを追加し CSS の範囲を検査する。
    page.body.insertAdjacentHTML(
      "afterbegin",
      '<nav><ul><li><a href="/__menu_probe__">メニュー検査用</a></li></ul></nav>',
    );
    const withMenu = extractListItems(args).items;
    return { url, items, nextPageUrl, menuStable: isDeepStrictEqual(items, withMenu) };
  } finally {
    page.defaultView?.close();
  }
}

async function article(context: Pages, site: CrawlSite, url: string) {
  const saved = await context.get(url);
  const page = documentOf({ url: saved.url, html: saved.text });
  try {
    return extractArticle({ page, pageUrl: saved.url, site, crawlDate: context.crawlDate });
  } finally {
    page.defaultView?.close();
  }
}

async function grade(work: string, baseline: CrawlSite, trials: Trial[]) {
  const context = await openPages(work, false);
  const expected = await listing(context, baseline);
  const saved = new Set(await htmlUrls(work));
  const urls = expected.items.map((i) => i.url).filter((u) => saved.has(u));
  const results = [];
  for (const { omit, input, generated, error } of trials) {
    const kind = !omit
      ? "full"
      : omit === expected.url
        ? "no-list"
        : urls.includes(omit)
          ? "held-article"
          : "other";
    const info = { kind, omit, input };
    if (!generated) {
      results.push({ ...info, error });
      continue;
    }
    const { site, verdict, review } = generated;
    const actual = await listing(context, site);
    const observation = await observeSite({
      site,
      context,
      crawlDate: context.crawlDate,
      options: { samplesPerSeed: 3, feedUrls: [], listUrls: [] },
    });
    const recheck = judgeSite({ site, observation });
    const articles = [];
    for (const url of urls) {
      const a = await article(context, baseline, url);
      // 未使用記事で見出しが取れない場合も不一致として残す。
      const b = await article(context, site, url).catch(() => null);
      articles.push({
        url,
        held: url === omit,
        linked: actual.items.some((item) => item.url === url),
        title: !!b && b.titleFromSelector && a.title === b.title,
        body: !!b && !!compact(a.body) && compact(a.body) === compact(b.body),
        date: !!b && a.siteDate === b.siteDate,
      });
    }
    const sameList =
      actual.url === expected.url &&
      expected.items.length > 0 &&
      isDeepStrictEqual(expected.items, actual.items);
    results.push({
      ...info,
      dir: generated.dir,
      inputVerdict: verdict,
      fullVerdict: recheck.verdict,
      review,
      seedPattern: baseline.seeds[0].url === site.seeds[0].url,
      sameCss: isDeepStrictEqual([baseline.list, baseline.detail], [site.list, site.detail]),
      sameList,
      nextPageUrl: actual.nextPageUrl,
      sameNextPage: actual.nextPageUrl === expected.nextPageUrl,
      menuStable: actual.menuStable,
      articles,
      reproduced:
        sameList &&
        actual.nextPageUrl === expected.nextPageUrl &&
        articles.length > 0 &&
        articles.every((a) => a.linked && a.title && a.body && a.date),
    });
  }
  return { expected, results };
}

type Trial = {
  input: string;
  omit?: string;
  generated?: Pick<Awaited<ReturnType<typeof rebuild>>, "site" | "dir" | "verdict" | "review">;
  error?: string;
};

export async function replay(source: string, output: string) {
  const work = resolve(source, "work");
  await mkdir(output, { recursive: true });
  const run = await mkdtemp(resolve(output, "replay-"));
  const trials: Trial[] = [];
  const urls = await htmlUrls(work);
  // HTML が2枚しかない場合は1枚抜くと比較自体が成立しない。
  for (const omit of [undefined, ...(urls.length > 2 ? urls : [])]) {
    const input = resolve(run, "input-" + trials.length, "work");
    await mask(work, input, omit);
    const trial: Trial = { input: relative(run, input), omit };
    trials.push(trial);
    try {
      const generated = await rebuild(input, run);
      const { dir, verdict, review } = generated;
      const { site, errors } = await loadSiteDef(resolve(dir, "site.json"));
      if (!site) throw Error(errors);
      trial.generated = { site, verdict, review, dir: relative(run, dir) };
    } catch (e) {
      trial.error = e instanceof Error ? e.message : String(e);
    }
  }
  const { site, errors } = await loadSiteDef(resolve(source, "site.json"));
  if (!site) throw Error(errors);
  if (
    site.seeds.length !== 1 ||
    site.seeds[0].format !== "html" ||
    site.seeds[0].list ||
    site.list?.childLists ||
    site.list?.pageAsArticle ||
    site.list?.rowAsArticle
  )
    throw Error("単一の HTML 一覧から記事にリンクする定義のみ対応");
  const report = await grade(work, site, trials);
  await saveJson(resolve(run, "comparison.json"), report);
  return { run, ...report };
}

if (import.meta.main) {
  const sources = process.argv.slice(2);
  if (!sources.length)
    throw Error("npm run survey:replay -- site.json と work があるディレクトリ ...");
  for (const source of sources) {
    const { run, results } = await replay(resolve(source), RESULTS_DIR);
    console.log(JSON.stringify({ source, run, results }, null, 2));
  }
}
