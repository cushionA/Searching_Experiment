import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import type { CrawlSite } from "../../shared/crawl-site.ts";
import { openPages } from "../../src/pages.ts";
import { documentOf } from "../dom.ts";

export type Example = {
  seed: string;
  original: CrawlSite;
  baseline?: "match" | "wrong" | "hold";
  samples?: string[];
  detail?: CrawlSite["detail"];
  review?: string[];
};
export async function dataset(work: string) {
  const cases: Example[] = JSON.parse(await readFile(resolve(work, "cases.json"), "utf8"));
  const pages = await openPages(work, false);
  async function doc(url: string) {
    const s = await pages.get(url);
    if (s.status !== 200 || !s.text) throw Error("入力HTMLなし " + url);
    return documentOf({ url: s.url, html: s.text });
  }
  return { cases, doc, crawlDate: pages.crawlDate, savedKind: pages.savedKind };
}
