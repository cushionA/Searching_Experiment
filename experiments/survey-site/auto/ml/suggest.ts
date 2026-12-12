import { resolve } from "node:path";
import { openPages, expandSeedUrl } from "../../src/pages.ts";
import { urlKey } from "../../shared/url-key.ts";
import { documentOf } from "../dom.ts";
import { learnDetail } from "../detail.ts";
import { inferNextPage } from "../pagination.ts";
import { contrast } from "./contrast.ts";
import { linkCandidates } from "./links.ts";

// 一覧から自動で1件を決める前に、違うURL列を返す上位候補を比較する。
export async function suggest(work: string, seed: string, articles: string[] = []) {
  const pages = await openPages(work, false);
  async function sample(url: string) {
    const saved = await pages.get(expandSeedUrl(url, pages.crawlDate));
    if (saved.status !== 200 || !saved.text || saved.pdf) throw Error("保存HTMLが必要です");
    return { url: saved.url, html: saved.text };
  }
  const page = documentOf(await sample(seed));
  try {
    if (articles.length !== 0 && articles.length !== 2)
      throw Error("比較する記事URLは2件指定してください");
    const samples = await Promise.all(articles.map(sample));
    const nextPage = inferNextPage(page);
    const listCandidates = linkCandidates(page)
      .sort((a, b) => b.rule - a.rule)
      .slice(0, 3)
      .map(({ css, urls, rule }) => ({
        list: { articleLink: css, nextPage },
        score: rule,
        count: urls.length,
        exampleKeys: urls.slice(0, 3),
        sampleMatches: articles.length
          ? articles.filter(
              (u, i) => urls.includes(urlKey(u)) || urls.includes(urlKey(samples[i].url)),
            ).length
          : undefined,
      }));
    if (!articles.length) return { listCandidates };
    if (urlKey(samples[0].url) === urlKey(samples[1].url))
      throw Error("別の記事を指定してください");
    const { template, review } = learnDetail(samples);
    const docs: [Document, Document] = [documentOf(samples[0]), documentOf(samples[1])];
    try {
      const { fixed, safe, suggested } = contrast(docs, template.detail, review);
      return {
        listCandidates,
        originalDetail: template.detail,
        review,
        fixed,
        additionalExclusions: safe,
        suggestedDetail: suggested,
      };
    } finally {
      docs.forEach((p) => p.defaultView?.close());
    }
  } finally {
    page.defaultView?.close();
  }
}

if (import.meta.main) {
  const [work, seed, ...articles] = process.argv.slice(2);
  if (!work || !seed) throw Error("npm run survey:suggest -- WORK SEED [記事URL1 記事URL2]");
  console.log(JSON.stringify(await suggest(resolve(work), seed, articles), null, 2));
}
