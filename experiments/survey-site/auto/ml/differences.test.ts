import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { expect, it } from "vitest";
import { documentOf } from "../dom.ts";
import { extractRows } from "../../src/selectors.ts";
import type { ListItem } from "../../src/items.ts";
import { listDifferences, nearbyHeading } from "./differences.ts";

const item = (key: string): ListItem => ({
  url: "https://example.org/" + key,
  urlKey: "https://example.org/" + key,
  listTitleNorm: key,
  siteDate: null,
});

it("同じ先頭3件の後から片方だけの例を選び、全順位の組を出す", () => {
  const base = ["a", "b", "c"].map(item);
  const extra = ["d", "e", "f", "g", "h"].map(item);
  const diffs = listDifferences([[...base, ...extra], base, [item("z")]]);
  expect(diffs).toMatchObject([
    {
      leftRank: 1,
      rightRank: 2,
      relation: "leftSuperset",
      shared: 3,
      overlap: 3 / 8,
      firstDifferentRow: 4,
      onlyLeft: { count: 5, examples: [{ title: "d" }, { title: "f" }, { title: "h" }] },
      onlyRight: { count: 0, examples: [] },
    },
    { leftRank: 1, rightRank: 3, relation: "disjoint", shared: 0 },
    { leftRank: 2, rightRank: 3, relation: "disjoint", shared: 0 },
  ]);
  expect(listDifferences([base])).toEqual([]);
  expect(listDifferences([])).toEqual([]);
});

it("順序だけ、日付とタイトル、照合キーだけの差を区別する", () => {
  const a = item("a"),
    b = item("b");
  expect(
    listDifferences([
      [a, b],
      [b, a],
    ])[0],
  ).toMatchObject({
    relation: "orderOnly",
    firstDifferentRow: 1,
    orderExample: { left: { title: "a" }, right: { title: "b" } },
  });
  expect(
    listDifferences([
      [a, b],
      [a, { ...b, listTitleNorm: "更新", siteDate: "2026-12-10" }],
    ])[0],
  ).toMatchObject({
    relation: "same",
    firstDifferentRow: 2,
    changedMetadata: 1,
    changedExample: { right: { title: "更新", date: "2026-12-10" } },
  });
  const section = item("a#part");
  expect(listDifferences([[section], [{ ...section, urlKey: a.urlKey }]])[0]).toMatchObject({
    relation: "same",
    keyRelation: "disjoint",
    firstDifferentRow: null,
  });
  expect(listDifferences([[a], [a, section]])[0]).toMatchObject({
    relation: "rightSuperset",
    normalizedRelation: "same",
    firstDifferentRow: 2,
  });
});

it("同じURLが別の欄に出ても採用された要素の見出しを使う", () => {
  const page = documentOf({
    url: "https://example.org/",
    html: '<h2>新着</h2><ul><li><a href="/1">最初</a></li></ul><nav aria-label="別欄"><a href="/1">重複</a><a href="/2">メニュー</a></nav>',
  });
  const sources = new Map<ListItem, Element>();
  const { items } = extractRows(page, { articleLink: "a" }, "2026-12-12", page.URL, sources);
  expect(items.map((i) => nearbyHeading(sources.get(i)!))).toEqual(["新着", "別欄"]);
  page.defaultView?.close();
});

it("一括比較は未保存のURLを記録し、後続の一覧を処理する", () => {
  const dir = mkdtempSync(resolve(tmpdir(), "diff-"));
  try {
    const seed = "https://city.example/news/";
    const file = resolve(dir, "seeds.json");
    writeFileSync(file, JSON.stringify([seed + "missing", seed]));
    const args = [
      resolve(import.meta.dirname, "batch-diff.ts"),
      resolve(import.meta.dirname, "../../fixtures/distinct/work"),
      file,
      "--csv",
      resolve(dir, "diff.csv"),
    ];
    const result = spawnSync(process.execPath, args, { encoding: "utf8" });
    expect(result.status).toBe(1);
    const [failure, success] = result.stdout
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    expect(failure.error).toContain("未保存");
    expect(success.seed).toBe(seed);
    expect(success.listDiffs).toHaveLength(3);
    const csv = readFileSync(resolve(dir, "diff.csv"), "utf8").trim().split("\r\n");
    expect(csv).toHaveLength(5);
    expect(csv[1]).toContain("未保存");
    expect(csv[2]).toContain(success.listDiffs[0].relation);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}, 15000);
