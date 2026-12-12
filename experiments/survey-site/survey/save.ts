import { resolve } from "node:path";
import { openPages, expandSeedUrl } from "../src/pages.ts";
import { RESULTS_DIR, SURVEY_SITE_CODE_PATTERN } from "./results.ts";

const [code, ...urls] = process.argv.slice(2);
if (!SURVEY_SITE_CODE_PATTERN.test(code) || !urls.length) {
  throw Error("npm run survey:save -- G1-001 URL [URL ...]");
}
const dir = resolve(RESULTS_DIR, code, "work");
const pages = await openPages(dir, true);
for (const url of urls) {
  const saved = await pages.get(expandSeedUrl(url, pages.crawlDate));
  console.log(
    JSON.stringify({
      url,
      status: saved.status,
      finalUrl: saved.url,
      file: saved.file && resolve(dir, saved.file),
      pdf: saved.pdf,
    }),
  );
}
