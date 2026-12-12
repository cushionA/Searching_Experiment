import { resolve } from "node:path";
import { openPages, expandSeedUrl } from "../../src/pages.ts";
import { urlKey } from "../../shared/url-key.ts";
import { documentOf } from "../dom.ts";
import { DetailInferenceError, learnDetail } from "../detail.ts";
import { contrast } from "./contrast.ts";
import { listReport } from "./list-report.ts";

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
    const pdfSamples: string[] = [],
      html: string[] = [],
      unavailable: string[] = [];
    for (const url of articles) {
      const kind = await pages.savedKind(url);
      if (kind === "pdf") pdfSamples.push(url);
      else if (kind === "html") html.push(url);
      else unavailable.push(url);
    }
    if (html.length < 2)
      return {
        seed,
        ...(await listReport(page, pages)),
        pdfSamples,
        unavailable,
        suggestedDetail: undefined,
        review: articles.length ? ["本文の比較には保存済みの異なるHTML記事が2件必要です"] : [],
      };
    const samples = await Promise.all(html.slice(0, 2).map(sample));
    if (urlKey(samples[0].url) === urlKey(samples[1].url))
      throw Error("別の記事を指定してください");
    const docs: [Document, Document] = [documentOf(samples[0]), documentOf(samples[1])];
    try {
      const report = await listReport(
        page,
        pages,
        docs.map((page, i) => ({ page, url: html[i] })),
      );
      let learned;
      try {
        learned = learnDetail(samples);
      } catch (error) {
        if (!(error instanceof DetailInferenceError)) throw error;
        return {
          seed,
          ...report,
          pdfSamples,
          unavailable,
          suggestedDetail: undefined,
          review: [error.message],
        };
      }
      const { template, review } = learned;
      const { fixed, safe, suggested } = contrast(docs, template.detail, review);
      return {
        seed,
        ...report,
        pdfSamples,
        unavailable,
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
  if (!work || !seed) throw Error("npm run survey:suggest -- WORK SEED [記事URL ...]");
  console.log(JSON.stringify(await suggest(resolve(work), seed, articles), null, 2));
}
