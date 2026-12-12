import { JSDOM } from "jsdom";
import type { CrawlSite } from "../shared/crawl-site.ts";
import { toJstDateString } from "../shared/date.ts";
import { collectItems, resolveHttpUrl } from "./items.ts";

export function extractFeedItems({
  xml,
  feedUrl,
  site,
  crawlDate,
}: {
  xml: string;
  feedUrl: string;
  site: CrawlSite;
  crawlDate: string;
}) {
  const doc = new JSDOM(xml, { contentType: "application/xml" }).window.document;
  const root = doc.documentElement.localName;
  if (!["feed", "RDF", "rss"].includes(root)) throw Error("RSS / Atom ではありません");
  const atom = root === "feed";
  const { items, add } = collectItems(site.list);
  for (const entry of doc.getElementsByTagNameNS("*", atom ? "entry" : "item")) {
    const children = [...entry.children];
    const text = (name: string) =>
      children.find((el) => el.localName === name)?.textContent?.trim();
    const link = atom
      ? children
          .find(
            (el) => el.localName === "link" && ["alternate", null].includes(el.getAttribute("rel")),
          )
          ?.getAttribute("href")
      : text("link");
    const raw = atom ? text("published") || text("updated") : text("pubDate") || text("date");
    const date = new Date(raw ?? "");
    const iso = Number.isFinite(date.getTime()) ? toJstDateString(date) : null;
    add(
      resolveHttpUrl(link ?? null, feedUrl),
      text("title") ?? "",
      iso && iso <= crawlDate ? iso : null,
    );
  }
  return items;
}
