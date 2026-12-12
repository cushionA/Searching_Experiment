// 最初の2記事だけで、固定文を本文と誤認した場合の再探索と除外の候補を作る。
import { LOW_AGREEMENT } from "../detail.ts";
import type { CrawlSite } from "../../shared/crawl-site.ts";
import { containers, grams, noise, overlap, selectors, textOf, unique } from "../dom.ts";
type Detail = CrawlSite["detail"];

function distance(a: Element, b: Element) {
  let steps = 0;
  for (let n: Element | null = a; n && !n.contains(b); n = n.parentElement) steps++;
  return steps;
}

// 比較実験用。リンクを除いた文字密度と日本語の文章らしさを補助点にする。
function prose(node: Element, links: number) {
  const text = textOf(node);
  const kana = text.match(/[ぁ-ゖ]/gu)?.length ?? 0;
  const marks = text.match(/[。、]/gu)?.length ?? 0;
  const density = Math.max(0, text.length - links) / (1 + node.querySelectorAll("*").length);
  return (
    0.1 * Math.min(1, (kana * 5) / text.length) +
    0.1 * Math.min(1, (marks * 30) / text.length) +
    0.1 * Math.min(1, density / 40)
  );
}

function alternative(pages: Document[], title: string, japanese: boolean) {
  const heads = pages.map((p) => unique(p, title));
  if (heads.some((h) => !h)) return;
  const pool = new Set<string>();
  for (const el of pages[0].querySelectorAll(containers)) {
    if (textOf(el).length >= 15) selectors(el).forEach((s) => pool.add(s));
  }
  let best = -Infinity,
    chosen;
  for (const selector of pool) {
    const nodes = pages.map((p) => unique(p, selector));
    const [a, b] = nodes;
    if (!a || !b || !textOf(a) || !textOf(b) || textOf(a) === textOf(b)) continue;
    const common = overlap(grams(textOf(a)), grams(textOf(b))).f1;
    const scores = [a, b].map((node, i) => {
      const head = heads[i]!;
      const length = textOf(node).length;
      const links = [...node.querySelectorAll("a")].reduce((n, s) => n + textOf(s).length, 0);
      const hops = distance(node, head) + distance(head, node);
      return (
        (japanese ? prose(node, links) : 0) +
        Math.log1p(length) * 0.14 -
        1.4 * common -
        (0.55 * links) / length -
        0.11 * hops +
        0.15 * Number(!!node.closest("article,main,[role=main]"))
      );
    });
    const score = Math.min(...scores) - 0.001 * selector.length;
    if (score > best) {
      best = score;
      chosen = selector;
    }
  }
  return chosen;
}

function blocks(page: Document, selector: string) {
  const root = unique(page, selector);
  const result = new Map<string, string>();
  if (!root) return result;
  const limit = textOf(root).length / 2;
  for (const el of root.querySelectorAll("div,p,ul,ol,aside,section,address,footer,table")) {
    const text = textOf(el);
    if (text.length < 10 || text.length > limit) continue;
    const css = selectors(el).find((s) => /[.#]/.test(s) && unique(page, s) === el);
    if (css) result.set(css, text);
  }
  return result;
}

// 解析中にDOMを変更する。検証用の記事を混ぜずに学習用2件を渡す。
export function contrast(
  pages: [Document, Document],
  detail: Detail,
  review: string[] = [],
  japanese = false,
) {
  const original = detail.body?.[0];
  if (!original || detail.body?.length !== 1) throw Error("単一の本文セレクタが必要");
  for (const page of pages) {
    for (const s of ["script", "style", "noscript", ...(detail.exclude ?? [])]) {
      for (const el of page.body.querySelectorAll(s)) el.replaceChildren();
    }
  }
  const body = pages.map((page) => unique(page, original));
  const fixed = !!body[0] && !!body[1] && !!textOf(body[0]) && textOf(body[0]) === textOf(body[1]);
  let chosen;
  if (fixed) {
    for (const page of pages) {
      for (const el of page.querySelectorAll(noise + ",header,footer," + detail.title))
        el.replaceChildren();
    }
    chosen = alternative(pages, detail.title, japanese);
  }
  const selector = chosen ?? original;
  const [a, b] = pages.map((p) => blocks(p, selector));
  const remove = [...a].filter(([css, text]) => b.get(css) === text).map(([css]) => css);
  const flagged = fixed && review.includes(LOW_AGREEMENT);
  // 同一の文でも本文の一部の場合がある。名前にも補助欄の手掛かりがある場合だけ提案。
  const safe =
    chosen && !flagged
      ? []
      : remove.filter((s) =>
          /reader|links?|social|share|print|related|cookie|gdpr|feedback/i.test(s),
        );
  const suggested = {
    ...detail,
    body: flagged && chosen ? [chosen] : detail.body,
    exclude: [...new Set([...(detail.exclude ?? []), ...safe])],
  };
  return { fixed, chosen, remove, flagged, safe, suggested };
}
