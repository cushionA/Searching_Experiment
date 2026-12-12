import type { CrawlList } from "../shared/crawl-site.ts";
import { parseSiteDate } from "../shared/parse-site-date.ts";
import { extractRows } from "../src/selectors.ts";
import { selectors, textOf } from "./dom.ts";

type Row = { row: Element; link: Element };

// 順位決定済みのリンク列から、上位の反復単位まで行を広げる。
// 同じ親に複数の記事があるときはまとめない。
function* layouts(list: CrawlList) {
  if (list.item) {
    yield list;
    return;
  }
  const path = list.articleLink!.split(/\s*>\s*/);
  yield { ...list, item: list.articleLink, articleLink: ":scope" };
  const descendant = list.articleLink!.match(
    /^([.#\w-]+(?:\s+[.#\w-]+)*)\s+(a(?:[.#][\w-]+)?(?:\[href\])?)$/,
  );
  if (descendant) yield { ...list, item: descendant[1], articleLink: descendant[2] };
  if (!path.every((part) => /^[.#\w-]+(?:\[href\])?$/.test(part))) return;
  for (let i = 1; i < path.length && i <= 5; i++) {
    const item = path.slice(0, -i).join(" > ");
    if (/^(?:body|html|main|ul|ol|tbody)$/.test(path.at(-i - 1)!)) break;
    yield { ...list, item, articleLink: ":scope > " + path.slice(-i).join(" > ") };
  }
}

function rowsFor(page: Document, list: CrawlList) {
  const rows: Row[] = [];
  for (const row of page.querySelectorAll(list.item!)) {
    const links = list.articleLink === ":scope" ? [row] : row.querySelectorAll(list.articleLink!);
    if (links.length > 1) return [];
    if (links.length) rows.push({ row, link: links[0] });
  }
  return rows;
}

// 日付らしい記述でも、題名中の施行日・締切日等は採用しない。
const published = /(?:公開|掲載|公示|公表|発表|更新|投稿)[日年月時:：]/;
const deadline = /締[め切]|期限|開催|実施日|施行|申込|募集期間|deadline|event/i;
const dateOnly =
  /^(?:[【(\[])?(?:(?:令和|平成|昭和|[RHS])?(?:元|\d{1,4})[年./-])?\d{1,2}[月./-]\d{1,2}日?(?:\([月火水木金土日]\))?[】)\]]?$/i;

function dateScore(el: Element, crawlDate: string) {
  const label = textOf(el);
  const parsed = parseSiteDate(el.getAttribute("datetime") || el.textContent || "", crawlDate);
  if (!parsed || deadline.test(el.className + " " + label)) return 0;
  if (el.querySelector("a") && !dateOnly.test(label)) return 0;
  if (label.length <= 40 && published.test(label)) return 5;
  if (el.matches("time,[datetime]")) return 4;
  if (dateOnly.test(label)) return 3;
  if (label.length <= 32 && /date|time/i.test(el.className) && /^[\d令平昭]/.test(label)) return 2;
  return 0;
}

function dateNode({ row, link }: Row, crawlDate: string) {
  let best: Element | undefined,
    score = 0;
  for (const el of [row, ...row.querySelectorAll("*")]) {
    if (el === link && !el.hasAttribute("datetime")) continue;
    if (el.closest("a") && !link.contains(el)) continue;
    // 「受付締切：<time>…」のようにラベルだけが直前にあるケース。
    if (el !== row && deadline.test(el.previousSibling?.textContent?.trim().slice(-12) ?? ""))
      continue;
    const value = dateScore(el, crawlDate);
    if (!value) continue;
    if (
      el.parentElement !== row &&
      el !== row &&
      deadline.test(textOf(el.parentElement!).slice(0, 12))
    )
      continue;
    if (value > score) {
      best = el;
      score = value;
    } else if (value === score && best && !best.contains(el)) best = undefined;
  }
  return best;
}

// 「第123号［令和8年4月1日］（PDF ...）」のような発行日が末尾に反復する場合。
// 題名内の別の日付を使わないように、抽出器が返す最後の日付とも照合する。
function issueDate(row: Element, crawlDate: string) {
  const text = textOf(row);
  const stamp = text.match(/号\[([^\]]+)\](?:掲載)?(?:\(PDF[^)]*\))?$/i)?.[1];
  if (!stamp || !dateOnly.test(stamp)) return false;
  const date = parseSiteDate(stamp, crawlDate);
  return date && date === parseSiteDate(row.textContent ?? "", crawlDate, { last: true });
}

function titleNode({ row, link }: Row) {
  const label = textOf(link);
  const generic = /^(?:詳細(?:はこちら)?|こちら|詳しく見る|PDF|more|readmore|ダウンロード)?$/i.test(
    label,
  );
  const candidates = generic ? row : link;
  let best: Element | undefined,
    score = 0;
  for (const el of candidates.querySelectorAll("h1,h2,h3,h4,h5,h6,span,p,div,td,strong,dd")) {
    const text = textOf(el);
    if (!text || text === label || dateOnly.test(text) || el.querySelector("time,[datetime]"))
      continue;
    if (/(?:category|badge|tag|date|time|label|icon)/i.test(el.className)) continue;
    const heading =
      el.matches("h1,h2,h3,h4,h5,h6") || /title|ttl|headline|subject|ntit|__t$/i.test(el.className);
    if (!heading && (text.length < 6 || (!generic && text.length < label.length * 0.4))) continue;
    if (
      !heading &&
      !generic &&
      !link.querySelector("time,[datetime],[class*=date]") &&
      !/description/i.test(el.className)
    )
      continue;
    if (generic && !heading && !el.matches("td")) continue;
    const clutter = el.querySelector("[class*=label],[class*=category],[class*=badge]") !== null;
    const value = (heading ? 1000 : 0) + Math.min(text.length, 250) + (clutter ? 0 : 300);
    if (value > score) {
      score = value;
      best = el;
    }
  }
  if (best) {
    const plain = textOf(best).replace(/^(new|新着)|(new|新着)$/gi, "");
    const child = [...best.children].find((el) => textOf(el) === plain);
    if (child && plain) return child;
  }
  return best;
}

// 読み取り側が最初に取得する要素が各行の推定と一致するか確認する。
function field(rows: Row[], nodes: (Element | undefined)[], requireAll: boolean) {
  const i = nodes.findIndex(Boolean);
  if (i < 0 || nodes.filter(Boolean).length < Math.max(2, rows.length * (requireAll ? 1 : 0.8)))
    return;
  const node = nodes[i]!,
    root = rows[i].row;
  const choices = new Set<string>();
  if (node === root) choices.add(":scope");
  else {
    for (const css of selectors(node)) if (/^\.[\w-]+$/.test(css)) choices.add(css);
    choices.add(node.localName);
    const path = [];
    for (let el: Element | null = node; el && el !== root; el = el.parentElement) {
      const siblings = [...el.parentElement!.children].filter((s) => s.localName === el!.localName);
      path.unshift(
        el.localName + (siblings.length > 1 ? `:nth-of-type(${siblings.indexOf(el) + 1})` : ""),
      );
    }
    choices.add(":scope > " + path.join(" > "));
  }
  return [...choices].find((css) =>
    rows.every(
      ({ row }, j) => (css === ":scope" ? row : row.querySelector(css)) === (nodes[j] ?? null),
    ),
  );
}

export function inferListMetadata(page: Document, list: CrawlList, crawlDate: string): CrawlList {
  if (
    !list.articleLink ||
    list.allLinks ||
    list.rowAsArticle ||
    list.childLists ||
    list.pageAsArticle
  )
    return list;
  const original = extractRows(page, list, crawlDate).items;
  if (original.length < 2) return list;
  let best = list,
    score = 0;
  for (const layout of layouts(list)) {
    const rows = rowsFor(page, layout);
    if (rows.length < original.length) break;
    const next = { ...layout };
    if (!list.date && !list.dateBefore) {
      const date = field(
        rows,
        rows.map((r) => dateNode(r, crawlDate)),
        false,
      );
      if (date) next.date = date;
      else if (rows.every(({ row }) => issueDate(row, crawlDate))) {
        next.date = ":scope";
        next.dateLast = true;
      } else if (
        rows.every(
          ({ row }) =>
            row.matches("dd") &&
            row.previousElementSibling?.matches("dt") &&
            dateScore(row.previousElementSibling, crawlDate),
        )
      )
        next.dateBefore = "dt";
    }
    if (!list.title && !list.titleBefore && !list.titleColumnHeader) {
      const title = field(rows, rows.map(titleNode), true);
      if (title) next.title = title;
    }
    const value = Number(!!(next.date || next.dateBefore)) + Number(!!next.title);
    if (
      value <= score ||
      (next.title === list.title && next.date === list.date && next.dateBefore === list.dateBefore)
    )
      continue;
    const items = extractRows(page, next, crawlDate).items;
    if (
      items.length !== original.length ||
      items.some((item, i) => item.url !== original[i].url || item.urlKey !== original[i].urlKey)
    )
      continue;
    if (next.title && !list.title && new Set(items.map((item) => item.listTitleNorm)).size < 2)
      continue;
    best = next;
    score = value;
    if (score === 2) break;
  }
  return best;
}
