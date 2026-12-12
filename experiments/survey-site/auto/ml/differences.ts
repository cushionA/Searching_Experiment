import type { ListItem } from "../../src/items.ts";
import { urlKey } from "../../shared/url-key.ts";

type Row = ListItem & { heading?: string };

// 見出しを探す範囲はリンクを含む枠と、その直前の見出しに限定する。
// 他の一覧行の中にある見出しは遡らない。
export function nearbyHeading(link: Element) {
  const heading = "h1,h2,h3,h4,h5,h6,caption,[role=heading]";
  for (let el: Element | null = link; el && el.localName !== "body"; el = el.parentElement) {
    const label = el.getAttribute("aria-label");
    if (el !== link && label && el.matches("nav,section,table,ul,ol,[role=region]"))
      return label.trim().slice(0, 100);
    for (let prev = el.previousElementSibling; prev; prev = prev.previousElementSibling) {
      if (prev.matches(heading)) return prev.textContent.trim().replace(/\s+/g, " ").slice(0, 100);
      if (prev.localName === el.localName || prev.matches("ul,ol,table,section,article")) break;
    }
  }
}

// 比較の主軸は実際に返すURL。照合キーやフラグメントを除いた比較も併記する。
function relation(a: string[], b: string[]) {
  const left = new Set(a),
    right = new Set(b);
  const shared = [...left].filter((url) => right.has(url)).length;
  if (shared === left.size && shared === right.size) {
    const order = [...right];
    return [...left].every((u, i) => order[i] === u) ? "same" : "orderOnly";
  }
  if (shared === right.size) return "leftSuperset";
  if (shared === left.size) return "rightSuperset";
  return shared ? "partial" : "disjoint";
}

function example(row: Row) {
  return {
    url: row.url,
    title: row.listTitleNorm.slice(0, 160),
    date: row.siteDate,
    heading: row.heading,
  };
}

function uniqueTo(rows: Row[], other: Map<string, Row>) {
  const only = rows.filter((i) => !other.has(i.url));
  // 差分が多い場合も冒頭の同一カテゴリで埋め尽くさない。
  const sample =
    only.length <= 3 ? only : [only[0], only[Math.floor(only.length / 2)], only.at(-1)!];
  return { count: only.length, examples: sample.map(example) };
}

const sameText = (a: Row, b: Row) =>
  a.listTitleNorm === b.listTitleNorm && a.siteDate === b.siteDate;
function compare(left: Row[], right: Row[]) {
  const a = new Map(left.map((i) => [i.url, i] as const));
  const b = new Map(right.map((i) => [i.url, i] as const));
  const onlyLeft = uniqueTo(left, b),
    onlyRight = uniqueTo(right, a);
  const shared = left.length - onlyLeft.count;
  const changed = left.filter((i) => b.has(i.url) && !sameText(i, b.get(i.url)!));
  const first = left.findIndex(
    (l, i) => !right[i] || l.url !== right[i].url || !sameText(l, right[i]),
  );
  const firstDifferentRow =
    first >= 0 ? first + 1 : left.length === right.length ? null : left.length + 1;
  const urls = [...a.keys()],
    others = [...b.keys()];
  const comparison = relation(urls, others);
  const orderIndex =
    comparison === "orderOnly" ? urls.findIndex((url, i) => url !== others[i]) : -1;
  const common = left.find((i) => b.has(i.url));
  return {
    relation: comparison,
    keyRelation: relation(
      left.map((i) => i.urlKey),
      right.map((i) => i.urlKey),
    ),
    normalizedRelation: relation(urls.map(urlKey), others.map(urlKey)),
    shared,
    sharedExample: common ? example(common) : undefined,
    overlap: shared / (a.size + b.size - shared || 1),
    firstDifferentRow,
    onlyLeft,
    onlyRight,
    changedMetadata: changed.length,
    changedExample: changed.length
      ? { left: example(changed[0]), right: example(b.get(changed[0].url)!) }
      : undefined,
    orderExample:
      orderIndex < 0
        ? undefined
        : { left: example(left[orderIndex]), right: example(right[orderIndex]) },
  };
}

export function listDifferences(groups: Row[][]) {
  return groups.flatMap((left, i) =>
    groups.slice(i + 1).map((right, j) => ({
      leftRank: i + 1,
      rightRank: i + j + 2,
      ...compare(left, right),
    })),
  );
}
