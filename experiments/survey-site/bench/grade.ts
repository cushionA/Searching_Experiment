// 生成した result.json と回答の result.json を、同じ保存ページに同じ方法で当てて比べる。
// 一覧: 記事 URL 集合の Jaccard。ページ送り: 1ページ目での遷移先。題名: 正規化後の一致。本文: 文字 bigram の Dice。
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { JSDOM } from "jsdom";
import { urlKey } from "../shared/url-key.ts";
import { resolveHttpUrl } from "../src/items.ts";
import { compact } from "../auto/dom.ts";
import { goldListUrls, linkUrls, safeAll, selectorValid, type GoldResult } from "./gold.ts";

type ResultLike = GoldResult;
type FetchRecord = {
  seedUrl: string;
  log: { url: string; role: string; status?: number; file?: string; finalUrl?: string }[];
};

export function dice(a: string, b: string) {
  if (!a && !b) return 1;
  if (!a || !b) return 0;
  const grams = (s: string) => {
    const m = new Map<string, number>();
    for (let i = 0; i < s.length - 1; i++) m.set(s.slice(i, i + 2), (m.get(s.slice(i, i + 2)) ?? 0) + 1);
    return m;
  };
  const A = grams(a);
  const B = grams(b);
  let common = 0;
  for (const [g, n] of A) common += Math.min(n, B.get(g) ?? 0);
  return (2 * common) / (a.length - 1 + (b.length - 1) || 1);
}

export function jaccard(a: string[], b: string[]) {
  const A = new Set(a.map(urlKey));
  const B = new Set(b.map(urlKey));
  const union = new Set([...A, ...B]);
  if (!union.size) return null;
  let inter = 0;
  for (const x of A) if (B.has(x)) inter++;
  return inter / union.size;
}

const bodySelectors = (r: ResultLike, roles = ["body"]) =>
  roles.flatMap((role) => (r.detail_page.content?.[role] ?? []).map((b) => b.selector));
const excludedOf = (r: ResultLike) => (r.excluded_selectors ?? []).map((e) => e.selector);
const contentRoles = ["body", "abstract", "subheadline", "heading", "table", "unclassified", "toc"];

// 本番の抽出と同じく、script 等と除外セレクタを除いてから、本文セレクタに合う要素をすべて並べる。
export function articleOf(html: string, url: string, r: ResultLike, roles = ["body"]) {
  const page = new JSDOM(html, { url }).window.document;
  try {
    const title = compact(safeAll(page, r.detail_page.title?.selector)[0]?.textContent ?? "");
    for (const css of ["script", "style", "noscript", ...excludedOf(r)])
      for (const el of safeAll(page, css)) el.remove();
    const selectors = bodySelectors(r, roles).filter((s) => selectorValid(page, s));
    const nodes = selectors.length ? safeAll(page, selectors.join(",")) : [];
    // 入れ子で両方に合う要素は外側だけ数える。
    const outer = nodes.filter((n) => !nodes.some((m) => m !== n && m.contains(n)));
    return { title, body: compact(outer.map((n) => n.textContent ?? "").join("")) };
  } finally {
    page.defaultView?.close();
  }
}

function nextHref(page: Document, selector?: string | null) {
  const el = safeAll(page, selector)[0];
  const url = resolveHttpUrl(el?.getAttribute("href") ?? null, page.baseURI);
  return url ? urlKey(url) : null;
}

export async function gradeSite(gold: GoldResult, generated: ResultLike | null, snapDir: string) {
  const fetch: FetchRecord = JSON.parse(await readFile(join(snapDir, "fetch.json"), "utf8"));
  const pages = JSON.parse(await readFile(join(snapDir, "work", "pages.json"), "utf8")).pages as Record<
    string,
    { status: number; file?: string; finalUrl?: string }
  >;
  const html = async (url: string) => {
    const p = pages[url];
    return p?.status === 200 && p.file?.endsWith(".html")
      ? { text: await readFile(join(snapDir, "work", p.file), "utf8"), url: p.finalUrl ?? url }
      : undefined;
  };
  const seed = await html(fetch.seedUrl);
  if (!seed) return { evaluable: false, reason: "seed_not_saved" } as const;
  const page = new JSDOM(seed.text, { url: seed.url }).window.document;
  const goldUrls = goldListUrls(page, gold);
  const goldNext = nextHref(page, gold.list_page.next_page_url?.selector);
  const genUrls = generated?.list_page.article_url?.selector
    ? linkUrls(page, generated.list_page.article_url.selector, excludedOf(generated)).filter(
        (u) => urlKey(u) !== urlKey(page.URL),
      )
    : [];
  const genNext = generated ? nextHref(page, generated.list_page.next_page_url?.selector) : null;
  page.defaultView?.close();
  if (!goldUrls.length) return { evaluable: false, reason: "gold_list_empty" } as const;
  const j = jaccard(goldUrls, genUrls) ?? 0;
  const goldSet = new Set(goldUrls.map(urlKey));
  const hit = genUrls.filter((u) => goldSet.has(urlKey(u))).length;
  const articles = [];
  for (const entry of fetch.log.filter((e) => e.role === "gold-article")) {
    const doc = await html(entry.url);
    if (!doc) continue;
    const g = articleOf(doc.text, doc.url, gold);
    if (!g.title || !g.body) {
      articles.push({ url: entry.url, evaluable: false });
      continue;
    }
    const gAll = articleOf(doc.text, doc.url, gold, contentRoles);
    const n = generated ? articleOf(doc.text, doc.url, generated) : { title: "", body: "" };
    articles.push({
      url: entry.url,
      evaluable: true,
      titleMatch: g.title === n.title,
      goldTitle: g.title.slice(0, 80),
      genTitle: n.title.slice(0, 80),
      bodyDice: dice(g.body, n.body),
      bodyDiceAllRoles: dice(gAll.body, n.body),
      goldBodyLength: g.body.length,
      genBodyLength: n.body.length,
    });
  }
  return {
    evaluable: true,
    list: {
      gold: goldUrls.length,
      generated: genUrls.length,
      jaccard: j,
      precision: genUrls.length ? hit / genUrls.length : 0,
      recall: hit / goldUrls.length,
      match: j >= 0.8,
    },
    next: { gold: goldNext, generated: genNext, match: goldNext === genNext },
    articles,
  } as const;
}

export type SiteGrade = Awaited<ReturnType<typeof gradeSite>>;

type Row = { code: string; status: string; rendering: string; browser?: string; grade: SiteGrade };
export function summarize(rows: Row[]) {
  const evaluable = rows.filter((r) => r.grade.evaluable);
  const graded = evaluable as (Row & { grade: Extract<SiteGrade, { evaluable: true }> })[];
  const arts = graded.flatMap((r) => r.grade.articles.filter((a) => a.evaluable)) as {
    titleMatch: boolean;
    bodyDice: number;
  }[];
  const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);
  const allPass = graded.filter((r) => {
    const a = r.grade.articles.filter((x) => x.evaluable) as { titleMatch: boolean; bodyDice: number }[];
    return (
      r.grade.list.match &&
      a.length > 0 &&
      a.every((x) => x.titleMatch) &&
      mean(a.map((x) => x.bodyDice))! >= 0.9
    );
  });
  const statuses: Record<string, number> = {};
  for (const r of rows) statuses[r.status] = (statuses[r.status] ?? 0) + 1;
  const reasons: Record<string, number> = {};
  for (const r of rows.filter((r) => !r.grade.evaluable))
    reasons[(r.grade as { reason: string }).reason] = (reasons[(r.grade as { reason: string }).reason] ?? 0) + 1;
  const goldNext = graded.filter((r) => r.grade.next.gold);
  const dynamicRows = rows.filter((r) => r.rendering === "dynamic" && r.browser);
  return {
    sites: rows.length,
    statuses,
    notEvaluable: reasons,
    evaluable: graded.length,
    listMatch: graded.filter((r) => r.grade.list.match).length,
    listJaccardMean: mean(graded.map((r) => r.grade.list.jaccard)),
    nextFound: goldNext.filter((r) => r.grade.next.match).length,
    nextGold: goldNext.length,
    nextFalsePositive: graded.filter((r) => !r.grade.next.gold && r.grade.next.generated).length,
    articles: arts.length,
    titleMatch: arts.filter((a) => a.titleMatch).length,
    bodyDiceMean: mean(arts.map((a) => a.bodyDice)),
    bodyDiceAtLeast09: arts.filter((a) => a.bodyDice >= 0.9).length,
    allPass: allPass.length,
    dynamicAsPlaywright: dynamicRows.filter((r) => r.browser === "playwright").length,
    dynamicWithDefinition: dynamicRows.length,
  };
}
