import { urlKey } from "../../shared/url-key.ts";
import { extractArticle } from "../../src/selectors.ts";
import { compact, grams, overlap } from "../dom.ts";
import { saveJson } from "../generator.ts";
import { contrast } from "./contrast.ts";
import { dataset } from "./input.ts";

const [work, out] = process.argv.slice(2);
const { cases, doc, crawlDate } = await dataset(work);
const results = [];
for (const { seed, samples, original, detail, review } of cases) {
  if (!detail || samples?.length !== 3) continue;
  if (new Set(samples.map(urlKey)).size !== 3) throw Error("3件の異なる記事が必要です");
  const [a, b, test] = samples;
  const pages: [Document, Document] = [await doc(a), await doc(b)];
  const japanese = contrast(
    [pages[0].cloneNode(true) as Document, pages[1].cloneNode(true) as Document],
    detail,
    review,
    true,
  );
  const result = contrast(pages, detail, review);
  pages.forEach((p) => p.defaultView?.close());
  const { chosen, remove, flagged } = result;
  const candidate = chosen ? { ...detail, body: [chosen] } : detail;

  const guarded = flagged ? candidate : detail;
  const variants = {
    baseline: detail,
    replace: candidate,
    replaceAndRemove: { ...candidate, exclude: [...(candidate.exclude ?? []), ...remove] },
    guarded,
    guardedAndRemove: result.suggested,
    japanese: japanese.suggested,
  };
  const page = await doc(test);
  try {
    const extract = (config: typeof original.detail) => {
      const copy = page.cloneNode(true) as Document;
      return compact(
        extractArticle({
          page: copy,
          pageUrl: page.URL,
          crawlDate,
          site: { ...original, detail: config },
        }).body,
      );
    };
    const ref = grams(extract(original.detail));
    const scores = Object.fromEntries(
      Object.entries(variants).map(([name, d]) => [name, overlap(grams(extract(d)), ref).f1]),
    );
    results.push({ code: original.code, seed, test, ...result, scores });
  } finally {
    page.defaultView?.close();
  }
}
if (!results.length) throw Error("3記事が揃ったケースがありません");
await saveJson(out, results);
for (const key of Object.keys(results[0].scores)) {
  const scores = results.map((r) => r.scores[key]);
  console.log(
    key,
    scores.length,
    scores.reduce((a, b) => a + b) / scores.length,
    scores.filter((x) => x >= 0.9).length,
  );
}
