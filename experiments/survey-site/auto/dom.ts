import { DefuddleClass } from "defuddle/node";
import { JSDOM } from "jsdom";

export type Sample = { url: string; html: string; listTitle?: string };
export type Hint = { selector: string; title: string; text: string; removed: Set<string> };

export function compact(text: string) {
  return text.normalize("NFKC").replace(/\s+/gu, "");
}

export function documentOf(sample: Sample) {
  return new JSDOM(sample.html, { url: sample.url }).window.document;
}

// debug で得るパスは仮説。Defuddle の変更が元 DOM に混ざらないよう別の文書を使う。
export function discover(sample: Sample): Hint {
  const page = documentOf(sample);
  const log = console.log;
  try {
    // 同期 parse の間だけデバッグ出力を抑え、CLI の JSON と分ける。
    console.log = () => {};
    const result = new DefuddleClass(page, {
      url: sample.url,
      debug: true,
      useAsync: false,
      fetch: async () => {
        throw Error("オフライン専用");
      },
    }).parse();
    return {
      selector: result.debug?.contentSelector ?? "",
      title: compact(result.title),
      text: compact(JSDOM.fragment(result.content).textContent ?? ""),
      removed: new Set(result.debug?.removals.map((r) => compact(r.text)).filter(Boolean)),
    };
  } finally {
    console.log = log;
    page.defaultView?.close();
  }
}

// 文字5-gramの多重集合。本文の重複や末尾の欠落も得点に反映する。
export function grams(text: string) {
  const counts = new Map<string, number>();
  for (let i = 0; i <= text.length - 5; i++) {
    const key = text.slice(i, i + 5);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return { counts, size: Math.max(0, text.length - 4) };
}

export function overlap(predicted: ReturnType<typeof grams>, expected: ReturnType<typeof grams>) {
  let common = 0;
  for (const [key, count] of predicted.counts) {
    common += Math.min(count, expected.counts.get(key) ?? 0);
  }
  return {
    precision: common / (predicted.size || 1),
    recall: common / (expected.size || 1),
    f1: (2 * common) / (predicted.size + expected.size || 1),
  };
}

// CSS のエスケープが必要なもの、数値 ID、ハッシュや一時的な状態は候補から外す。
function stable(token: string) {
  return (
    /^[a-zA-Z_][\w-]{0,59}$/.test(token) &&
    !/(?:\d{2}|[a-f\d]{7}|^(?:active|selected|current|css-|js-))/i.test(token)
  );
}
function names(node: Element) {
  return [
    ...(stable(node.id) ? ["#" + node.id] : []),
    ...[...node.classList]
      .filter(stable)
      .slice(0, 5)
      .map((c) => "." + c),
  ];
}

export function selectors(node: Element) {
  const tag = node.localName;
  const own = names(node);
  const result = new Set([tag, ...own, ...own.map((s) => tag + s)]);
  if (node.getAttribute("itemprop") === "articleBody") result.add('[itemprop="articleBody"]');
  const parent = node.parentElement;
  if (parent && parent.localName !== "body") {
    for (const name of [parent.localName, ...names(parent)]) {
      result.add(name + " > " + tag);
      for (const token of own) result.add(name + " " + token);
    }
  }
  const ancestor = parent?.closest("article,main");
  if (ancestor) for (const token of [tag, ...own]) result.add(ancestor.localName + " " + token);
  return [...result];
}

export function unique(page: Document, selector: string) {
  if (!selector) return null;
  try {
    const nodes = page.querySelectorAll(selector);
    return nodes.length === 1 ? nodes[0] : null;
  } catch {
    return null;
  }
}

export function textOf(node: Element) {
  return compact(node.textContent ?? "");
}

export const noise =
  "aside,nav,footer,[hidden],[role=navigation],.related,.related-articles,.share,.social,.ads,.advertisement,.recommendations,.comments,.breadcrumb,.byline";
export const containers =
  "article,main,section,div,td,blockquote,[itemprop=articleBody],[role=main]";

function distribution(node: Element) {
  const counts: Record<string, number> = Object.create(null);
  for (const child of node.children) counts[child.localName] = (counts[child.localName] ?? 0) + 1;
  for (const tag in counts) counts[tag] /= node.children.length;
  return counts;
}

export function features(node: Element, heading: Element | null) {
  const parents: string[] = [];
  for (let p = node.parentElement; p && parents.length < 4; p = p.parentElement)
    parents.push(p.localName);
  const length = textOf(node).length;
  const ratio = (selector: string) =>
    [...node.querySelectorAll(selector)].reduce((n, el) => n + textOf(el).length, 0) /
    (length || 1);
  return {
    tag: node.localName,
    classes: [...node.classList].filter(stable),
    parents,
    children: distribution(node),
    length,
    paragraphs: node.querySelectorAll("p").length,
    paragraphRatio: ratio("p"),
    linkRatio: ratio("a"),
    heading: !heading
      ? "absent"
      : node.contains(heading)
        ? "inside"
        : heading.parentElement === node.parentElement
          ? "sibling"
          : heading.compareDocumentPosition(node) & 4
            ? "before"
            : "after",
  };
}

export type Fingerprint = ReturnType<typeof features>;

export function median(values: number[]) {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return (sorted[mid] + sorted[Math.floor((sorted.length - 1) / 2)]) / 2;
}

export function summarize(rows: Fingerprint[]) {
  const result = { ...rows[0] };
  for (const key of ["length", "paragraphs", "paragraphRatio", "linkRatio"] as const)
    result[key] = median(rows.map((r) => r[key]));
  result.classes = result.classes.filter((c) => rows.every((row) => row.classes.includes(c)));
  return result;
}

const ratio = (a: number, b: number) => (Math.min(a, b) + 1) / (Math.max(a, b) + 1);

// 記事間で異なる本文そのものは比較しない。重みは実験用の固定値。
export function similarity(a: Fingerprint, b: Fingerprint) {
  const classes = new Set([...a.classes, ...b.classes]);
  const classScore = classes.size
    ? a.classes.filter((c) => b.classes.includes(c)).length / classes.size
    : 0.5;
  const parentScore =
    a.parents.filter((tag, i) => b.parents[i] === tag).length /
    Math.max(1, a.parents.length, b.parents.length);
  const childScore = Object.keys(a.children).reduce(
    (s, k) => s + Math.min(a.children[k], b.children[k] ?? 0),
    0,
  );
  return (
    0.09 * Number(a.tag === b.tag) +
    0.12 * classScore +
    0.15 * parentScore +
    0.18 * childScore +
    0.1 * Number(a.heading === b.heading) +
    0.12 * (1 - Math.abs(a.paragraphRatio - b.paragraphRatio)) +
    0.1 * (1 - Math.abs(a.linkRatio - b.linkRatio)) +
    0.08 * ratio(a.paragraphs, b.paragraphs) +
    0.06 * ratio(a.length, b.length)
  );
}
