// 一覧候補を列挙し、比較ページとの差分を含む特徴量で順位を付ける。LLM も Python も使わない。
// 重みは回答データ（開発用の分割だけ）で学習した値を list-weights.json に持つ。
import type { CrawlList } from "../shared/crawl-site.ts";
import { urlKey } from "../shared/url-key.ts";
import { resolveHttpUrl } from "../src/items.ts";
import { extractRows } from "../src/selectors.ts";
import { listOptions } from "./ml/regions.ts";

export type Reference = { doc: Document; kind: "next" | "top" | "menu" };
export type ListCandidate = {
  list: CrawlList;
  urls: string[];
  kind: string;
  rule: number;
  x: Record<string, number>;
};

export function rowUrls(page: Document, list: CrawlList, crawlDate: string) {
  try {
    const { items } = extractRows(page, list, crawlDate, page.URL);
    return [...new Set(items.map((i) => urlKey(i.url)))];
  } catch {
    return [];
  }
}

function allLinks(page: Document) {
  const urls = new Set<string>();
  for (const a of page.querySelectorAll("a[href]")) {
    const url = resolveHttpUrl(a.getAttribute("href"), page.baseURI);
    if (url) urls.add(urlKey(url));
  }
  return urls;
}

const KINDS = ["path", "attribute", "repeat", "column", "fragment"];

export function listCandidates(
  page: Document,
  crawlDate: string,
  references: Reference[] = [],
  limit = 60,
): ListCandidate[] {
  const options = listOptions(page, crawlDate).slice(0, limit);
  const pageLinks = allLinks(page);
  const refs = references.map((r) => ({ ...r, links: allLinks(r.doc) }));
  const seedKey = urlKey(page.URL);
  const raw = options.map((o) => {
    const urls = rowUrls(page, o.list, crawlDate).filter((u) => u !== seedKey);
    return { o, urls };
  });
  const maxRule = Math.max(...raw.map((r) => r.o.rule), 0);
  const maxCount = Math.max(...raw.map((r) => r.urls.length), 1);
  return raw
    .filter((r) => r.urls.length >= 2)
    .map(({ o, urls }, index) => {
      const own = new Set(urls);
      const x: Record<string, number> = {};
      for (const [k, v] of Object.entries(o.x ?? {})) x["link_" + k] = Number(v) || 0;
      x.rule = o.rule;
      x.ruleGap = maxRule - o.rule;
      x.rank = Math.log1p(index);
      x.count = Math.log1p(urls.length);
      x.countShare = urls.length / maxCount;
      x.pageShare = urls.length / Math.max(pageLinks.size, 1);
      for (const k of KINDS) x["kind_" + k] = Number(o.kind === k);
      x.dateBefore = Number(!!o.list.dateBefore);
      x.allLinks = Number(!!o.list.allLinks);
      x.itemNamed = Number(/[.#]/.test(o.list.item ?? o.list.articleLink ?? ""));
      x.selectorLength = Math.log1p((o.list.item ?? "").length + (o.list.articleLink ?? "").length);
      for (const kind of ["next", "top"] as const) {
        const ref = refs.find((r) => r.kind === kind || (kind === "top" && r.kind === "menu"));
        x[kind + "_has"] = Number(!!ref);
        if (!ref) {
          x[kind + "_same"] = 0;
          x[kind + "_any"] = 0;
          x[kind + "_ratio"] = 0;
          x[kind + "_zero"] = 0;
          continue;
        }
        // 同じセレクタを比較ページに当てる。メニューは同じ URL、記事一覧は別の URL を返す。
        const there = rowUrls(ref.doc, o.list, crawlDate);
        const same = there.filter((u) => own.has(u)).length;
        x[kind + "_same"] = same / urls.length;
        x[kind + "_any"] = urls.filter((u) => ref.links.has(u)).length / urls.length;
        x[kind + "_ratio"] = Math.min(2, there.length / urls.length);
        x[kind + "_zero"] = Number(there.length === 0);
      }
      // トップの新着欄にも載る記事一覧と、どのページにもある共通メニューを分けるための組み合わせ。
      for (const kind of ["next", "top"] as const) {
        x[kind + "_same_dated"] = x[kind + "_same"] * (x.link_dated ?? 0);
        x[kind + "_same_long"] = x[kind + "_same"] * (x.link_long ?? 0);
        x[kind + "_same_menu"] = x[kind + "_same"] * Math.max(x.link_menu ?? 0, x.link_menuName ?? 0);
      }
      return { list: o.list, urls, kind: o.kind, rule: o.rule, x };
    })
    .map((c, _, all) => {
      // 同じ行の集まりを指す候補（画像のリンクと題名のリンクなど）の中での相対値。
      const own = new Set(c.urls);
      const cluster = all.filter((d) => {
        const shared = d.urls.filter((u) => own.has(u)).length;
        return shared / Math.min(d.urls.length, c.urls.length) >= 0.5;
      });
      const max = (key: string) => Math.max(...cluster.map((d) => d.x[key] ?? 0));
      const maxCount = Math.max(...cluster.map((d) => d.urls.length));
      c.x.clusterSize = Math.log1p(cluster.length);
      c.x.clusterCount = c.urls.length / maxCount;
      c.x.clusterLongGap = (c.x.link_long ?? 0) - max("link_long");
      c.x.clusterDatedGap = (c.x.link_dated ?? 0) - max("link_dated");
      c.x.clusterHeadingGap = (c.x.link_heading ?? 0) - max("link_heading");
      c.x.clusterRuleGap = c.rule - Math.max(...cluster.map((d) => d.rule));
      return c;
    });
}

export type Weights = { keys: string[]; mean: number[]; std: number[]; w: number[] };

export function scoreCandidates(candidates: ListCandidate[], weights: Weights) {
  const logits = candidates.map((c) =>
    weights.keys.reduce(
      (s, k, i) => s + weights.w[i] * (((c.x[k] ?? 0) - weights.mean[i]) / (weights.std[i] || 1)),
      0,
    ),
  );
  const top = Math.max(...logits);
  const exps = logits.map((l) => Math.exp(l - top));
  const total = exps.reduce((a, b) => a + b, 0);
  return candidates
    .map((c, i) => ({ ...c, logit: logits[i], probability: exps[i] / total }))
    .sort((a, b) => b.logit - a.logit);
}
