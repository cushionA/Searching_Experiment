import { siteForSeed } from "../../shared/crawl-site.ts";
import { expandSeedUrl } from "../../src/pages.ts";
import { extractListItems, extractRows } from "../../src/selectors.ts";
import { inferNextPage } from "../pagination.ts";
import { saveJson } from "../generator.ts";
import { crosscheck } from "./crosscheck.ts";
import { dataset } from "./input.ts";
import { linkCandidates } from "./links.ts";
import { listOptions } from "./regions.ts";

const [work, out] = process.argv.slice(2);
if (!work || !out) throw Error("node auto/ml/region-data.ts WORK OUT.json");
const { cases, doc, crawlDate, savedKind } = await dataset(work);
const results = [];
for (const { seed, baseline, original, samples } of cases) {
  if (!baseline) continue;
  const page = await doc(expandSeedUrl(seed, crawlDate));
  const articles = [];
  try {
    const previous = linkCandidates(page);
    // 同点時は生成順を維持。改良版も実際の提案コマンドと同じ順で生成する。
    const options = listOptions(page, crawlDate, previous);
    previous.sort((a, b) => b.rule - a.rule);
    const nextPage = inferNextPage(page);
    for (const option of options) {
      const { items } = extractRows(page, option.list, crawlDate);
      if (JSON.stringify(items.map((i) => i.urlKey)) !== JSON.stringify(option.urls))
        throw Error("抽出結果が違います " + seed + " " + JSON.stringify(option.list));
    }
    for (const url of samples ?? []) {
      if (articles.length === 2) break;
      if ((await savedKind(url)) === "html") articles.push({ url, page: await doc(url) });
    }
    const checked =
      articles.length === 2 ? crosscheck(page, crawlDate, options, articles) : undefined;
    // 生成・再生・照合が終わってから採点用の元定義を適用する。
    const site = siteForSeed(original, seed);
    const { items } = extractListItems({ page, pageUrl: page.URL, crawlDate, site });
    const expected = items.map((i) => i.urlKey),
      truth = new Set(expected);
    const types = { html: 0, pdf: 0, pdfHint: 0, unknown: 0 };
    for (const item of items) types[await savedKind(item.url)]++;
    function measure(rows: { urls: string[] }[]) {
      const rank = rows.findIndex((r) => JSON.stringify(r.urls) === JSON.stringify(expected)) + 1;
      const top = rows[0]?.urls ?? [];
      const f1 = (2 * top.filter((u) => truth.has(u)).length) / (top.length + truth.size || 1);
      return { count: rows.length, rank: rank || null, f1 };
    }
    const current = measure(options);
    if (new Set(expected).size !== expected.length) throw Error("重複した比較URL " + seed);
    results.push({
      code: site.code,
      host: page.location.hostname,
      seed,
      expected: items.length,
      types,
      previous: measure(previous),
      current,
      source: current.rank ? options[current.rank - 1].kind : null,
      checked: checked ? measure(checked.map((c) => c.option)) : undefined,
      checks: checked?.map(({ option, ...result }) => ({
        rank: options.indexOf(option) + 1,
        ...result,
      })),
      suggestions: options
        .slice(0, 3)
        .map(({ list, kind, rule, urls }) => ({
          list: { ...list, nextPage },
          kind,
          rule,
          count: urls.length,
        })),
    });
    if (results.length % 20 === 0) console.log(results.length);
  } finally {
    page.defaultView?.close();
    articles.forEach((a) => a.page.defaultView?.close());
  }
}
if (!results.length) throw Error("比較可能な一覧がありません");
function summary(rows: { rank: number | null; f1: number }[]) {
  const recall = (k: number) => rows.filter((r) => r.rank && r.rank <= k).length;
  return {
    n: rows.length,
    top1: recall(1),
    top3: recall(3),
    all: recall(Infinity),
    f1: rows.reduce((n, r) => n + r.f1, 0) / rows.length,
  };
}
const paired = results.filter((r) => r.checked);
const metrics = {
  previous: summary(results.map((r) => r.previous)),
  current: summary(results.map((r) => r.current)),
  beforeCheck: paired.length
    ? summary(
        paired.map((r) => ({
          ...r.current,
          rank: (r.current.rank ?? 0) > 5 ? null : r.current.rank,
        })),
      )
    : undefined,
  afterCheck: paired.length ? summary(paired.map((r) => r.checked!)) : undefined,
};
console.log(metrics);
await saveJson(out, { metrics, results });
