import { expect, it } from "vitest";
import { resolve } from "node:path";
import { documentOf } from "../dom.ts";
import { LOW_AGREEMENT } from "../detail.ts";
import { linkCandidates } from "./links.ts";
import { contrast } from "./contrast.ts";
import { suggest } from "./suggest.ts";

function page(html: string) {
  return documentOf({ html, url: "https://example.org/list" });
}
it("日付付きリストとメニューの候補を分離し、URL順が同じものをまとめる", () => {
  const rows = (path: string) =>
    [1, 2, 3]
      .map((i) => `<li><time>2026-11-0${i}</time><a href="/${path}/${i}">項目${i}</a></li>`)
      .join("");
  const doc = page(
    `<nav><ul>${rows("menu")}</ul></nav><main><ul class="news">${rows("info")}</ul></main>`,
  );
  const candidates = linkCandidates(doc).sort((a, b) => b.rule - a.rule);
  expect(candidates[0].urls).toEqual([1, 2, 3].map((n) => "https://example.org/info/" + n));
  expect(doc.querySelectorAll(candidates[0].css)).toHaveLength(3);
  expect(candidates.filter((c) => c.urls.join() === candidates[0].urls.join())).toHaveLength(1);
});

it("2件で同じ文章があっても一般的な共通段落は除外せず、案内欄だけを提案する", () => {
  const make = (i: number) =>
    page(
      `<h1>記事${i}</h1><article><p>${("お知らせの本文" + i).repeat(12)}</p><div class="notice">対象となる方の申込受付期間</div><div class="reader">閲覧用ソフトのインストール方法</div></article>`,
    );
  const result = contrast([make(1), make(2)], { title: "h1", body: ["article"] });
  expect(result.remove).toContain(".notice");
  expect(result.suggested.exclude).toEqual([".reader"]);
  expect(result.suggested.body).toEqual(["article"]);
});
it("固定文で既存判定も低い場合にだけ本文の差し替えを提案する", () => {
  const make = (i: number) =>
    page(
      `<main><h1>記事${i}</h1><article>${("お知らせ本文" + i).repeat(20)}</article><div class="note">同じ説明文が繰り返される</div></main>`,
    );
  const detail = { title: "h1", body: [".note"] };
  expect(contrast([make(1), make(2)], detail).suggested.body).toEqual([".note"]);
  const result = contrast([make(1), make(2)], detail, [LOW_AGREEMENT]);
  expect(result.flagged).toBe(true);
  expect(result.suggested.body).not.toEqual([".note"]);
});
it("保存済み記事を候補に照合し、同じ記事の二重指定は拒否する", async () => {
  const work = resolve(import.meta.dirname, "../../fixtures/distinct/work");
  const seed = "https://city.example/news/";
  const a = seed + "101",
    b = seed + "102";
  const result = await suggest(work, seed, [a, b]);
  expect(result.listCandidates).toHaveLength(3);
  expect(result.listDiffs[0]).toMatchObject({
    leftRank: 1,
    rightRank: 2,
    shared: 6,
    onlyLeft: { count: 6 },
    onlyRight: { count: 0 },
  });
  expect(result.listDiffs[0].onlyLeft.examples[0].url).toBe(seed + "201");
  expect(result.listCandidates[1].sampleMatches).toBe(2);
  expect(result.listCandidates.find((c) => c.count === 6 && c.sampleMatches === 2)).toBeDefined();
  expect(result.suggestedDetail?.body).toEqual(["article"]);
  await expect(suggest(work, seed, [a, a])).rejects.toThrow("別の記事");
});
