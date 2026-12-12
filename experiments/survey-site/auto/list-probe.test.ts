import { expect, it } from "vitest";
import { documentOf } from "./dom.ts";
import { inferList } from "./list.ts";
import { probeList } from "./list-probe.ts";

const url = "https://city.example/";
const date = "2026-12-01";
function block(id: string, labels: string[], base: number, dated = false) {
  return `<ul id="${id}">${labels
    .map(
      (label, i) =>
        `<li>${dated ? `<time>2026-11-${29 - i}</time>` : ""}<a href="/${base + i}">${label}</a></li>`,
    )
    .join("")}</ul>`;
}
const menu = block("one", ["トップ", "案内", "施設", "窓口", "市政", "観光", "福祉", "防災"], 100);
const titles = [
  "中央図書館の開館時間を変更します",
  "市民広場の通行規制を実施します",
  "市役所から防災訓練のご案内",
];
const news = block("two", titles, 200, true);
const saved = new Set([url + "200", url + "201"]);
const pageOf = (html: string) => documentOf({ url, html });

it("反復が多い上部メニューより日付降順の一覧を選び、生成CSSでメニューを除外する", () => {
  const page = pageOf(menu + news);
  expect(probeList(page, date, "repeat").list?.item).toBe("#one > li");
  const { list } = probeList(page, date);
  expect(list).toEqual({ item: "#two > li", date: "time", articleLink: "a[href]" });
  expect(inferList(page, saved, date)).toEqual(list);
});
it("保存URLを使う経路でも、タグ付きメニューを再び拾う広いCSSは返さない", () => {
  const page = pageOf("<header>" + menu + "</header>" + block("two", ["発表", "公募"], 200));
  expect(inferList(page, saved, date).item).toBe("#two > li");
});
it("上にある記事一覧を位置だけで除かず、ページ番号と次へを除外する", () => {
  const pager = block("one", ["1", "2", "3", "4", "5", "次へ"], 100);
  expect(probeList(pageOf(news + pager), date).list?.item).toBe("#two > li");
});
it("区別できない同格の一覧、メニューだけ、CSSで絞れない一覧では保留する", () => {
  const second = block("other", titles, 300, true);
  expect(probeList(pageOf(news + second), date).reason).toContain("拮抗");
  expect(probeList(pageOf(menu), date).list).toBeNull();
  const anonymous = (menu + news).replaceAll(/ id="[^"]+"/g, "");
  expect(probeList(pageOf(anonymous), date).reason).toContain("CSS");
});

it("長いメニューと短い記事で生じる誤選択を、別ページの共通リンクで保留に変える", () => {
  const links = block(
    "one",
    [
      "子育て・教育に関する手続き",
      "住民票の写しの取得方法について",
      "税金の納付について調べる",
      "公共施設の利用方法について",
      "ごみと資源の分別方法を調べる",
      "高齢者向けサービスを調べる",
    ],
    100,
  );
  const page = pageOf(
    links +
      block(
        "two",
        ["募集開始", "臨時休館", "交通情報", "審査結果", "新規開設", "再開のお知らせ"],
        200,
      ),
  );
  const reference = documentOf({ url: url + "other", html: links });
  expect(probeList(page, date).list?.item).toBe("#one > li");
  expect(probeList(page, date, "context", reference).list).toBeNull();
  expect(() => probeList(page, date, "context", page)).toThrow(/別ページ/);
});

const brief = ["募集開始", "休館", "入札", "人事", "新刊", "公告"];
const undated = block("two", brief, 200);
function other(html: string) {
  return documentOf({ url: url + "comparison", html });
}

it("固有の行3件で一覧を特定し、別ページにも載った3件を抽出から落とさない", () => {
  const page = pageOf(menu + undated);
  const ref = other(
    menu.replace('/100"', '/100?utm_source=social"') + block("three", brief.slice(0, 3), 200),
  );
  const before = probeList(page, date, "context", ref);
  const after = probeList(page, date, "distinct", ref);
  expect(before.list).toBeNull();
  expect(after.candidates[0].evidence).toEqual({
    sharedCount: 3,
    residual: 3,
    repeated: 3,
    uniqueCount: 6,
  });
  expect(after.candidates[1].evidence?.sharedCount).toBe(8);
  expect(after.list?.item).toBe("#two > li");
  expect(page.querySelectorAll(after.list!.item!)).toHaveLength(6);
});

it("共通の枠がない、残り2件、同格の候補が2組のときは加点で強引に選ばない", () => {
  const page = pageOf(menu + undated);
  expect(probeList(page, date, "distinct", other("")).list).toBeNull();
  expect(
    probeList(page, date, "distinct", other(menu + block("three", brief.slice(0, 4), 200))).list,
  ).toBeNull();
  const tied = pageOf(menu + undated + block("other", brief, 300));
  expect(probeList(tied, date, "distinct", other(menu)).reason).toContain("拮抗");
});

it("同じラベル、リンク先の表記違い、ページ番号、行構造のばらつきには加点しない", () => {
  const repeated = block("two", Array(6).fill("詳細"), 200);
  const tracked = undated.replace(/href="\/2(\d\d)"/g, 'href="/200?utm_source=$1"');
  const pager = block("two", ["1", "2", "3", "4", "5", "次へ"], 200);
  const uneven = undated.replace(
    /<li>(<a href="\/20[123]".*?<\/a>)<\/li>/g,
    "<li><strong>$1</strong></li>",
  );
  for (const html of [repeated, tracked, pager, uneven]) {
    const result = probeList(pageOf(menu + html), date, "distinct", other(menu));
    expect(result.candidates.every((c) => !c.bonus)).toBe(true);
    expect(result.list).toBeNull();
  }
});

it("関連欄は別ページでリンクが入れ替わっても同じDOM構造なら加点しない", () => {
  const page = pageOf(menu + undated + block("related", titles, 300));
  const ref = other(menu + block("related", titles, 400));
  const result = probeList(page, date, "distinct", ref);
  expect(result.list?.item).toBe("#two > li");
  expect(result.candidates.find((c) => c.example.endsWith("/300"))?.sharedLayout).toBe(true);
  expect(() =>
    probeList(page, date, "distinct", documentOf({ url: url + "?utm_source=test", html: menu })),
  ).toThrow(/別ページ/);
});

it("次のページと記事を別に選び、2ページ目でも同じCSSで次へ進む", () => {
  const from = (n: number) =>
    pageOf(
      news +
        `<nav class="pager"><span aria-current="page">${n}</span><a href="?page=${n + 1}">${n + 1}</a>
     <a rel="next" href="?page=${n + 1}">次へ</a></nav>`,
    );
  const css = probeList(from(1), date).list?.nextPage;
  expect(css).toBeTruthy();
  expect(from(2).querySelector(css!)?.getAttribute("href")).toBe("?page=3");
  expect(inferList(from(1), saved, date).nextPage).toBe(css);
});

it("最終ページにもrel=nextがある場合はアイコン付きの次ページだけに絞る", () => {
  const page = pageOf(
    '<div class="pager"><a rel="next" href="?page=9">最後</a><a rel="next" href="?page=2"><i></i></a></div>',
  );
  const result = probeList(page, date);
  expect(result.list).toBeNull();
  expect(page.querySelectorAll(result.nextPage!)).toHaveLength(1);
  expect(page.querySelector(result.nextPage!)?.getAttribute("href")).toBe("?page=2");
});

it("現在ページの隣の番号、親のnext、リンク自身のnextを推定する", () => {
  for (const row of [
    '<li><span class="current">1</span></li><li><a href="?page=2">2</a></li>',
    '<li class="next"><a href="?page=2">次</a></li>',
    '<li><a class="next" href="?page=2">&gt;</a></li>',
  ]) {
    const page = pageOf('<ul class="pagination">' + row + "</ul>");
    const css = probeList(page, date).nextPage;
    expect(page.querySelector(css!)?.getAttribute("href")).toBe("?page=2");
  }
});

it("次の記事、別ホスト、無効なボタン、矛盾するページ送りは採用しない", () => {
  for (const html of [
    '<a rel="next" href="/story/2.html">次の記事</a>',
    '<a rel="next" href="https://outside.example/?page=2">次へ</a>',
    '<a aria-disabled="true" rel="next" href="?page=2">次へ</a>',
    '<a rel="next" href="?page=2">次へ</a><a class="next" href="?page=3">次へ</a>',
    '<a class="next" href="#here">次へ</a>',
  ])
    expect(probeList(pageOf(html), date).nextPage).toBeUndefined();
});

it("リスト項目や画像・添付が同居するカードで見出しのURLを採用する", () => {
  for (const tag of ["article", 'div role="listitem"']) {
    const html = titles
      .map(
        (
          title,
          i,
        ) => `<${tag}><time>2026-11-${20 - i}</time><a href="/${i}"><img></a><h3><a href="/${i}">${title}</a></h3>
      <a href="/${i}">続きを読む</a><a href="/${i}.pdf">添付</a></${tag.split(" ")[0]}>`,
      )
      .join("");
    const page = pageOf('<div class="cards">' + html + "</div>");
    const { list } = probeList(page, date);
    expect(list?.item).toBeTruthy();
    expect(
      [...page.querySelectorAll(list!.item!)].map(
        (el) => el.querySelector(list!.articleLink!)?.textContent,
      ),
    ).toEqual(titles);
  }
});
