// site.json を既存の調査結果（result.json）の形にする。evaluation/scripts/site_json_to_result_json.py の移植。
// result.json に対応する項目がない site.json の項目は meta.notes に残す。
import type { CrawlSite } from "../shared/crawl-site.ts";

const UNMAPPED_LIST_KEYS = [
  "dateBefore",
  "dateLast",
  "allLinks",
  "titleBefore",
  "titleWithDate",
  "titleColumnHeader",
  "keepFragment",
  "rowAsArticle",
  "followRowLinks",
  "pageAsArticle",
  "childLists",
  "maxChildLists",
  "watchPdfContent",
  "articleUrlPattern",
  "articleUrlSource",
] as const;
const UNMAPPED_DETAIL_KEYS = ["date", "pdfLinks", "fragmentSection", "waitFor"] as const;

// 括弧と引用符の外にあるカンマで分ける（result.json は content の1要素に1セレクタ）。
export function splitTopLevelCommas(selector: string) {
  const parts: string[] = [];
  let depth = 0;
  let quote = "";
  let current = "";
  for (const ch of selector) {
    if (quote) {
      current += ch;
      if (ch === quote) quote = "";
    } else if (ch === '"' || ch === "'") {
      quote = ch;
      current += ch;
    } else if (ch === "(" || ch === "[") {
      depth++;
      current += ch;
    } else if (ch === ")" || ch === "]") {
      depth--;
      current += ch;
    } else if (ch === "," && depth === 0) {
      parts.push(current.trim());
      current = "";
    } else current += ch;
  }
  parts.push(current.trim());
  return parts.filter(Boolean);
}

export function combineItemLink(item?: string, link?: string) {
  if (item && link && link !== ":scope")
    return splitTopLevelCommas(item)
      .map((i) => `${i} ${link}`)
      .join(", ");
  if (item) return item;
  return link ?? null;
}

type Blank = { meta: Record<string, unknown> & { seed_url: string } };

export function toResultJson(site: CrawlSite, blank: Blank) {
  const seed = site.seeds.find((s) => s.url === blank.meta.seed_url) ?? site.seeds[0];
  const list: Record<string, unknown> = { ...(site.list ?? {}), ...(seed?.list ?? {}) };
  const detail = (site.detail ?? {}) as Record<string, unknown>;
  const notes: string[] = [];
  for (const k of UNMAPPED_LIST_KEYS)
    if (k in list) notes.push(`site.json list.${k}=${JSON.stringify(list[k])}`);
  for (const k of UNMAPPED_DETAIL_KEYS)
    if (k in detail) notes.push(`site.json detail.${k}=${JSON.stringify(detail[k])}`);
  if (seed?.format === "rss")
    notes.push("seed は rss（result.json は HTML 一覧前提のため list_page は参考値）");
  const dynamic = (b: unknown) => b === "playwright" || b === "patchright";
  const listDynamic = dynamic(list.browser ?? site.browser);
  const detailDynamic = dynamic(site.browser);
  const meta: Record<string, unknown> = {
    ...blank.meta,
    rendering: detailDynamic ? "dynamic" : "static",
    source: "survey-site-fill",
  };
  if (listDynamic !== detailDynamic) meta.list_rendering = listDynamic ? "dynamic" : "static";
  if (notes.length) meta.notes = notes.join(" / ");
  const bodies = ((detail.body as string[] | undefined) ?? []).flatMap(splitTopLevelCommas);
  const excluded = ((detail.exclude as string[] | undefined) ?? []).flatMap(splitTopLevelCommas);
  return {
    meta,
    list_page: {
      url: blank.meta.seed_url,
      article_url: {
        selector: combineItemLink(list.item as string | undefined, list.articleLink as string | undefined),
      },
      next_page_url: { selector: (list.nextPage as string | undefined) ?? null },
    },
    detail_page: {
      url: null,
      title: { selector: (detail.title as string | undefined) ?? null },
      content: bodies.length ? { body: bodies.map((selector) => ({ selector })) } : {},
      next_page_url: { selector: null },
    },
    intermediate_page: { selector: null, external: null, external_sample_value: null },
    ...(excluded.length && {
      excluded_selectors: excluded.map((selector) => ({ selector, reason: "other" })),
    }),
    review_result: null,
  };
}
