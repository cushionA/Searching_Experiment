import { urlKey } from "../../shared/url-key.ts";
import { resolveHttpUrl } from "../../src/items.ts";
import { navigation } from "../list-probe.ts";
import { selectors, textOf } from "../dom.ts";

type Link = { node: Element; url: URL; key: string; label: string };
type Group = { root: Element; path: string; links: Link[] };

function groups(page: Document) {
  const parents = new Map<Element, Map<string, Group>>();
  for (const node of page.querySelectorAll("a[href]")) {
    const url = resolveHttpUrl(node.getAttribute("href"), page.baseURI);
    if (!url) continue;
    const link = { node, url: new URL(url), key: urlKey(url), label: textOf(node) };
    let el: Element | null = node;
    let path = "a[href]";
    for (let depth = 0; depth < 8 && el?.parentElement; depth++) {
      const root: Element = el.parentElement;
      const byPath = parents.get(root) ?? new Map<string, Group>();
      parents.set(root, byPath);
      const group = byPath.get(path) ?? { root, path, links: [] };
      group.links.push(link);
      byPath.set(path, group);
      if (root === page.body) break;
      el = root;
      path = root.localName + " > " + path;
    }
  }
  return [...parents.values()].flatMap((v) => [...v.values()]);
}

function selectorFor({ root, path, links }: Group) {
  const page = root.ownerDocument;
  // 親だけを特定できない場合も、上位の枠とタグ列で候補を絞る。
  for (let el: Element | null = root; el && el !== page.documentElement; el = el.parentElement) {
    const names = selectors(el).sort(
      (a, b) => Number(!/^[#.]/.test(a)) - Number(!/^[#.]/.test(b)) || a.length - b.length,
    );
    for (const scope of names) {
      const css = scope + " > " + path;
      const found = page.querySelectorAll(css);
      if (found.length === links.length && links.every((l, i) => found[i] === l.node)) return css;
    }
    path = el.localName + " > " + path;
  }
}

export function features({ root, links, path }: Group) {
  const page = root.ownerDocument;
  const labels = links.map((l) => l.label);
  const fraction = (f: (l: Link) => boolean) => links.filter(f).length / links.length;
  const date = /(?:20\d{2}|令和\d+)[年./-]\s*\d{1,2}[月./-]|\d{1,2}月\d{1,2}日/;
  const identifier = [root, root.parentElement, root.parentElement?.parentElement]
    .map((el) => el?.id + " " + el?.className)
    .join(" ");
  const stems = new Set(links.map((l) => l.url.pathname.split("/").slice(0, -1).join("/")));
  const dated = fraction(({ node }) => {
    const row = node.closest("li,tr,article,dd,[role=listitem]") ?? node.parentElement!;
    return !!row.querySelector("time") || date.test(textOf(row).slice(0, 160));
  });
  return {
    count: Math.log1p(links.length),
    depth: path.split(">").length,
    menu: +!!root.closest(navigation),
    main: +!!root.closest("main,[role=main]"),
    menuName: +/menu|nav|footer|header|breadcrumb|pager|pagin/i.test(identifier),
    listName: +/news|press|update|release|topic|list|article|info|report/i.test(identifier),
    dated,
    long: fraction((l) => l.label.length >= 12),
    length: Math.log1p(labels.reduce((n, l) => n + l.length, 0) / links.length),
    distinct: new Set(labels).size / labels.length,
    numeric: fraction((l) => /\d{2}/.test(l.url.pathname + l.url.search)),
    file: fraction((l) => /\.(pdf|docx?|xlsx?)$/i.test(l.url.pathname)),
    control: fraction((l) => /^(?:\d+|次へ?|前へ?|トップ|ホーム|戻る)$/.test(l.label)),
    heading: fraction((l) => !!l.node.closest("h2,h3,h4")),
    local: fraction((l) => l.url.origin === page.location.origin),
    stems: stems.size / links.length,
    deep: fraction(
      (l) => l.url.pathname.split("/").length > page.location.pathname.split("/").length,
    ),
    related: fraction((l) =>
      l.url.pathname.startsWith(page.location.pathname.replace(/[^/]*$/, "")),
    ),
  };
}

// 教師データを使わずに全候補を列挙。URL 順が同じ候補は一つにまとめる。
// 同じ URL 列を返す枠が入れ子で複数あるときは、ID・クラスを使った短い CSS の枠を残す。
// 外側の body > main > ul … はページの改修で外れやすく、特徴量も外側の枠で測ってしまう。
function preference(css: string) {
  return [-(css.match(/[.#][\w-]+/g)?.length ?? 0), css.length];
}

// 教師データを使わずに全候補を列挙。URL 順が同じ候補は一つにまとめる。
export function linkCandidates(page: Document) {
  const chosen = new Map<string, { group: Group; css: string; urls: string[] }>();
  for (const group of groups(page)) {
    const urls = [...new Set(group.links.map((l) => l.key))];
    if (urls.length < 3) continue;
    const signature = JSON.stringify(urls);
    const css = selectorFor(group);
    if (!css) continue;
    const previous = chosen.get(signature);
    if (previous) {
      const [a, b] = [preference(css), preference(previous.css)];
      if (a[0] > b[0] || (a[0] === b[0] && a[1] >= b[1])) continue;
    }
    chosen.set(signature, { group, css, urls });
  }
  return [...chosen.values()].map(({ group, css, urls }) => {
    const x = features(group);
    return { css, urls, x, rule: ruleScore(x) };
  });
}

export function ruleScore(x: ReturnType<typeof features>) {
  return (
    3 * x.dated +
    2 * x.long +
    x.main +
    x.listName -
    5 * x.menu -
    3 * x.menuName -
    3 * x.control +
    0.5 * x.numeric
  );
}
