import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { extractRows, readUrl } from "../../src/selectors.ts";
import { documentOf } from "../dom.ts";
import { crosscheck } from "./crosscheck.ts";
import { listOptions } from "./regions.ts";
import { suggest } from "./suggest.ts";

const crawlDate = "2026-12-12";
const origin = "https://example.org";
const doc = (html: string, url = origin + "/news") => documentOf({ url, html });

it("フォーム名を拾わずに固定の遷移先を読む。動的なURLや非HTTPを除く", () => {
  const page = doc("<div></div>");
  const el = page.querySelector("div")!;
  function read(script: string) {
    el.setAttribute("onclick", script);
    return readUrl(el, "onclick", page.URL);
  }
  expect(
    read(
      "document.forms['formDetail'].action='/detail?id=2';document.forms['formDetail'].submit()",
    ),
  ).toBe(origin + "/detail?id=2");
  expect(read("window.open('one.html','_blank')")).toBe(origin + "/one.html");
  expect(read("location.href='/detail/' + id")).toBeNull();
  expect(read("setBtnVal('prev', 'page')")).toBeNull();
  expect(read("location.assign('javascript:void(0)')")).toBeNull();
});

it("同じ onclick の重複、data-href、通常リンクを分けて再生する", () => {
  const page = doc(
    '<main><div class="card" onclick="location.href=\'/x\'"><h2>題名</h2></div><div class="card" onclick="location.href=\'/x\'">詳細</div><div data-href="/y">別記事</div></main>',
  );
  const rows = listOptions(page, crawlDate).flatMap(
    (o) => extractRows(page, o.list, crawlDate).items,
  );
  expect(rows.map((r) => r.url)).toEqual([origin + "/x", origin + "/y"]);
  expect(rows[0].listTitleNorm).toBe("題名");
});

it.each(["", "<span>新着</span>"])(
  "見出しの後の2〜3要素周期で行外の和暦とリンクを対応付ける %s",
  (middle) => {
    const page = doc(
      '<main><dl id="news"><dt>お知らせ</dt>' +
        [1, 2]
          .map(
            (i) =>
              "<dt>令和8年11月" +
              i +
              "日</dt>" +
              middle +
              '<dd><a href="/p' +
              i +
              '">新着' +
              i +
              "</a></dd>",
          )
          .join("") +
        "</dl></main>",
    );
    const options = listOptions(page, crawlDate);
    expect(options[0].list.dateBefore).toBe("#news > dt");
    expect(extractRows(page, options[0].list, crawlDate).items.map((i) => i.siteDate)).toEqual([
      "2026-11-01",
      "2026-11-02",
    ]);
  },
);

it("1行に複数の列がある場合にPDFの列と同一ページ内の異なるアンカーを再現する", () => {
  const page = doc(
    '<table class="news">' +
      [1, 2, 3]
        .map(
          (i) =>
            '<tr><td><a href="/all#s' +
            i +
            '">項目</a></td><td><a href="/' +
            i +
            '.pdf">添付</a></td></tr>',
        )
        .join("") +
      "</table>",
  );
  const options = listOptions(page, crawlDate);
  const groups = options.map((o) =>
    extractRows(page, o.list, crawlDate).items.map((i) => i.urlKey),
  );
  expect(groups).toEqual(options.map((o) => o.urls));
  expect(groups).toContainEqual([1, 2, 3].map((i) => origin + "/all#s" + i));
  expect(groups).toContainEqual([1, 2, 3].map((i) => origin + "/" + i + ".pdf"));
});

it("保存記事の見出し、日付、構造の照合でナビと記事を区別する", () => {
  const page = doc(
    "<ul>" +
      [1, 2]
        .map(
          (i) =>
            "<li><time>令和8年11月" +
            i +
            '日</time><a href="/p' +
            i +
            '">制度変更のご案内' +
            i +
            "</a></li>",
        )
        .join("") +
      "</ul>",
  );
  const samples = [1, 2].map((i) => ({
    url: origin + "/p" + i,
    page: doc(
      "<article><h1>制度変更のご案内" + i + "</h1><time>2026-11-0" + i + "</time></article>",
      origin + "/p" + i,
    ),
  }));
  const options = listOptions(page, crawlDate);
  const other = {
    ...options[0],
    list: { articleLink: ".menu" },
    urls: [],
    rule: options[0].rule + 1,
  };
  const [first] = crosscheck(page, crawlDate, [other, ...options], samples);
  expect(first).toMatchObject({ sampleMatches: 2, evidence: { title: 1, date: 1, structure: 1 } });
});

it("拡張子のないPDFを一覧に残し、HTML見本が不足しても提案を返す", async () => {
  const work = await mkdtemp(join(tmpdir(), "survey-pdf-"));
  try {
    const seed = origin + "/news",
      pdf = origin + "/files/1";
    const pages = {
      [seed]: { file: "list.html", status: 200 },
      [pdf]: { pdf: true, status: 200 },
      [origin + "/view.pdf"]: { file: "view.html", status: 200 },
      [origin + "/xhtml"]: { file: "view.xml", status: 200 },
    };
    await writeFile(join(work, "pages.json"), JSON.stringify({ pages, crawlDate }));
    await writeFile(
      join(work, "list.html"),
      "<main><ul>" +
        ["files/1", "report.PDF?v=2", "view.pdf", "unknown"]
          .map((u) => '<li><a href="/' + u + '">' + u + "</a></li>")
          .join("") +
        "</ul></main>",
    );
    const result = await suggest(work, seed, [pdf, origin + "/report.PDF?v=2"]);
    expect(result.pdfSamples).toEqual([pdf]);
    expect(result.listCandidates[0].types).toEqual({ pdf: 1, pdfHint: 1, html: 1, unknown: 1 });
    expect(result.suggestedDetail).toBeUndefined();
    await writeFile(join(work, "view.html"), "<html><h1>短い記事</h1></html>");
    await writeFile(
      join(work, "view.xml"),
      '<?xml version="1.0"?><!DOCTYPE html><html><h1>別の短い記事</h1></html>',
    );
    const short = await suggest(work, seed, [pdf, origin + "/xhtml", origin + "/view.pdf"]);
    expect(short.listCandidates[0].sampleMatches).toBe(1);
    expect(short.review[0]).toContain("本文を推定できません");
  } finally {
    await rm(work, { recursive: true, force: true });
  }
});
