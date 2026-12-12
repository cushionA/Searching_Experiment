import { siteForSeed } from "../../shared/crawl-site.ts";
import { expandSeedUrl } from "../../src/pages.ts";
import { extractListItems } from "../../src/selectors.ts";
import { dataset } from "./input.ts";
import { linkCandidates } from "./links.ts";
import { saveJson } from "../generator.ts";

const [work, out] = process.argv.slice(2);
const { cases, doc, crawlDate } = await dataset(work);
const results = [];
for (const { original, seed, baseline } of cases) {
  if (!baseline) continue;
  const page = await doc(expandSeedUrl(seed, crawlDate));
  try {
    const candidates = linkCandidates(page);
    const site = siteForSeed(original, seed);
    const expected = extractListItems({ site, page, pageUrl: page.URL, crawlDate }).items.map(
      (i) => i.urlKey,
    );
    const truth = new Set(expected);
    const options = candidates.map(({ css, urls, x, rule }) => ({
      css,
      x,
      rule,
      exact: JSON.stringify(urls) === JSON.stringify(expected),
      f1: (2 * urls.filter((u) => truth.has(u)).length) / (urls.length + expected.length),
    }));
    results.push({ seed, host: page.location.hostname, code: site.code, baseline, options });
    if (results.length % 20 === 0) console.log(results.length);
  } finally {
    page.defaultView?.close();
  }
}
await saveJson(out, results);
