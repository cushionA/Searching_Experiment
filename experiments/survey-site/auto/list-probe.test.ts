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
