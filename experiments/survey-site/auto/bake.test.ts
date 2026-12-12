import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { beforeEach, afterEach, expect, it } from "vitest";
import { loadSiteDef } from "../survey/results.ts";
import { siteForSeed } from "../shared/crawl-site.ts";
import { bake } from "./bake.ts";
import { suggest } from "./ml/suggest.ts";

let out: string;
beforeEach(async () => {
  out = await mkdtemp(resolve(tmpdir(), "bake-"));
});
afterEach(async () => {
  await rm(out, { recursive: true, force: true });
});
async function save(name: string, data: unknown) {
  const file = resolve(out, name);
  await writeFile(file, typeof data === "string" ? data : JSON.stringify(data));
  return file;
}
const seed = "https://city.example/news/";
const work = resolve(import.meta.dirname, "../fixtures/distinct/work");
const base = {
  code: "G2-009",
  name: "実験市",
  groupNo: 2,
  enabled: true,
  publisherOrder: 7,
  url: "https://city.example/",
  browser: "axios",
  proxy: "internal",
  seeds: [{ url: seed, format: "html" }],
  list: {
    item: ".old",
    articleLink: "a",
    title: "span",
    date: "time",
    articleUrlPattern: "old",
    nextPage: ".next",
    maxPages: 3,
  },
  detail: { title: "h1", body: ["article"], exclude: ["aside"] },
  notes: "備考",
};
const ranked = {
  seed,
  listCandidates: [
    { score: 9, list: { item: "li", articleLink: "a", nextPage: "a.next" } },
    { score: 1, list: { articleLink: ".new a", score: 2 } },
  ],
  listDiffs: [],
  suggestedDetail: { title: "h2", body: ["main"], score: 1 },
};

it("指定順位だけを旧形式に反映し、旧CSSと候補用情報を残さず原本も変更しない", async () => {
  const file = await save("base.json", base),
    input = await save("report.json", ranked);
  const result = await bake(input, { base: file, out, rank: 2 });
  const path = resolve(result.root, base.code, "site.json");
  expect(JSON.parse(await readFile(path, "utf8"))).toEqual({
    ...base,
    list: { articleLink: ".new a", maxPages: 3 },
  });
  expect((await loadSiteDef(path)).site?.isEnabled).toBe(true);
  expect(JSON.parse(await readFile(file, "utf8"))).toEqual(base);
  const second = await bake(input, { base: file, out, detail: "suggested" });
  expect(second.root).not.toBe(result.root);
  const site = (await loadSiteDef(resolve(second.root, base.code, "site.json"))).site!;
  expect(site.detail).toEqual({ title: "h2", body: ["main"] });
  expect(site.list?.nextPage).toBe("a.next");
});

it("単体提案から収集をオフにした新規の下書きを作り、保存済み記事と照合する", async () => {
  const data = await suggest(work, seed, [seed + "101", seed + "102"]);
  const input = await save("one.json", data);
  const { root } = await bake(input, { out, code: "G1-004", name: "市広報", rank: 2, work });
  const path = resolve(root, "G1-004", "site.json");
  const raw = JSON.parse(await readFile(path, "utf8"));
  const stored = JSON.parse(await readFile(input, "utf8"));
  expect(raw).toMatchObject({
    groupNo: 1,
    enabled: false,
    name: "市広報",
    list: stored.listCandidates[1].list,
    detail: stored.suggestedDetail,
  });
  expect((await loadSiteDef(path)).site?.seeds[0].url).toBe(seed);
  data.listCandidates[1].count++;
  await expect(
    bake(await save("bad.json", data), { out, code: "G1-004", rank: 2, work }),
  ).rejects.toThrow("件数");
});

it("JSONLの指定したseedだけを変更し、他のHTML・RSSに継承された読み方を保つ", async () => {
  const second = seed + "{yyyy}/",
    third = seed + "other",
    feed = seed + "rss";
  const definition = {
    ...base,
    seeds: [
      ...base.seeds,
      { url: second, format: "html", list: { dateLast: true } },
      { url: third, format: "html", list: { item: ".keep" } },
      { url: feed, format: "rss" },
    ],
  };
  const input = await save(
    "choices.jsonl",
    [ranked, { ...ranked, seed: second }, { seed: third, error: "未保存" }]
      .map((r) => JSON.stringify(r))
      .join("\n"),
  );
  const ranks = await save("ranks.json", { [seed]: 1, [second]: { code: base.code, rank: 2 } });
  const source = await save("site.json", definition);
  const { root, sites, seeds } = await bake(input, { base: source, out, ranks });
  expect([sites, seeds]).toEqual([1, 2]);
  const site = (await loadSiteDef(resolve(root, base.code, "site.json"))).site!;
  expect(siteForSeed(site, seed).list).toEqual({ ...ranked.listCandidates[0].list, maxPages: 3 });
  expect(siteForSeed(site, second).list).toEqual({ articleLink: ".new a", maxPages: 3 });
  expect(siteForSeed(site, third).list).toEqual({ ...base.list, item: ".keep" });
  expect(siteForSeed(site, feed).list).toEqual(base.list);
});

it("該当定義が複数、未知の順位、RSS、別URL、壊れた設定では出力しない", async () => {
  const input = await save("in.json", ranked);
  const multiple = await save("sites.json", [base, { ...base, code: "G2-011" }]);
  await expect(bake(input, { base: multiple, out })).rejects.toThrow("一意");
  for (const rank of [0, -1, 1.2, 3])
    await expect(bake(input, { base: multiple, out, rank })).rejects.toThrow(/順位|範囲/);
  const rss = await save("rss.json", { ...base, seeds: [{ url: seed, format: "rss" }] });
  await expect(bake(input, { base: rss, out })).rejects.toThrow("HTML seed");
  await expect(bake(input, { base: multiple, out, seed: seed + "other" })).rejects.toThrow("候補");
  await expect(bake(input, { code: "../evil", out })).rejects.toThrow("コード");
  const broken = await save("invalid.json", {
    seed,
    listCandidates: [{ list: { articleLink: ":scope" } }],
  });
  await expect(bake(broken, { code: "G2-024", out })).rejects.toThrow("必須");
  expect((await readdir(out)).filter((name) => name.startsWith("bake-"))).toHaveLength(0);
  const single = await bake(input, { base: multiple, out, code: base.code });
  expect(single.sites).toBe(1);
});

it("以前のseedなしJSONは明示したURLを使い、新規で本文がなければ保留理由を残す", async () => {
  const input = await save("legacy.json", { listCandidates: ranked.listCandidates });
  await expect(bake(input, { code: "C-234", out })).rejects.toThrow("seed");
  const { root, review } = await bake(input, { code: "C-234", seed, out });
  expect(review).toBe(1);
  const current = JSON.parse(await readFile(resolve(root, "C-234/site.json"), "utf8"));
  expect(current.isEnabled).toBe(false);
  expect(current.detail).toEqual({ title: "h1" });
  expect(current).not.toHaveProperty("enabled");
  expect(current.seeds[0].url).toBe(seed);
});

it("本調査用に未承認の案、元定義との差と見本を渡し、通常の出力定義は変えない", async () => {
  const feed = seed + "rss";
  const source = await save("base.json", {
    ...base,
    seeds: [...base.seeds, { url: feed, format: "rss" }],
    list: { articleLink: "#block-a a" },
  });
  const input = await save("report.json", {
    seed,
    listCandidates: [{ list: { articleLink: "#block-b a" }, count: 6 }],
    listDiffs: [],
  });
  const ranks = await save("ranks.json", { [seed]: { rank: 1, reason: "固有の反復行" } });
  const opts = { base: source, out, work, ranks };
  const plain = await bake(input, opts);
  const { root } = await bake(input, { ...opts, preResearch: true });
  const dir = resolve(root, base.code);
  expect(await readdir(resolve(plain.root, base.code))).toEqual(["site.json"]);
  expect(await readFile(resolve(dir, "site.json"), "utf8")).toBe(
    await readFile(resolve(plain.root, base.code, "site.json"), "utf8"),
  );
  expect((await readdir(dir)).sort()).toEqual(["pre-research.json", "site.json", "work"]);
  const report = JSON.parse(await readFile(resolve(dir, "pre-research.json"), "utf8"));
  expect(report).toMatchObject({
    stage: "pre-research",
    status: "pending",
    detailSource: "inherited",
    untouchedSeeds: [feed],
    savedUrls: [seed, seed + "101", seed + "102", seed + "103"],
    proposals: [
      {
        rank: 1,
        reason: "固有の反復行",
        previousList: { articleLink: "#block-a a" },
        evidence: {
          count: 6,
          crawlDate: "2026-12-01",
          previousVsProposal: { oldCount: 6, keyRelation: "disjoint" },
        },
      },
    ],
  });
  const snapshot = JSON.parse(await readFile(resolve(dir, "work/pages.json"), "utf8"));
  expect(Object.keys(snapshot.pages)).toEqual(report.savedUrls);
  expect(await readFile(resolve(dir, "work/index.html"), "utf8")).toEqual(
    await readFile(resolve(work, "index.html"), "utf8"),
  );
  expect(await readFile(resolve(root, "review.csv"), "utf8")).toContain("重複なし");
});

it("保存ページなしの案は未比較とし、見本や検査済みの記録を作らない", async () => {
  const { root } = await bake(await save("report.json", ranked), {
    out,
    code: base.code,
    preResearch: true,
  });
  const dir = resolve(root, base.code);
  expect((await readdir(dir)).sort()).toEqual(["pre-research.json", "site.json"]);
  expect(JSON.parse(await readFile(resolve(dir, "pre-research.json"), "utf8"))).toMatchObject({
    detailSource: "suggestedDetail",
    proposals: [{ evidence: null }],
  });
  expect(await readFile(resolve(root, "review.csv"), "utf8")).toContain("未比較");
});

it("一覧の補完は保存済みの行だけで行い、順位決定時の候補を残す", async () => {
  const raw = { articleLink: "ul > li > a" };
  const input = await save("data.json", { seed, listCandidates: [{ list: raw, count: 2 }] });
  const opts = { out, code: base.code, metadata: true, preResearch: true };
  await expect(bake(input, opts)).rejects.toThrow("--work");
  await save("pages.json", {
    crawlDate: "2026-12-01",
    pages: { [seed]: { status: 200, file: "index.html" } },
  });
  await save(
    "index.html",
    '<ul><li><time>2026-11-20</time><a href="x">甲</a></li><li><time>2026-11-19</time><a href="y">乙</a></li></ul>',
  );
  const { root } = await bake(input, { ...opts, work: out });
  const dir = resolve(root, base.code);
  const site = (await loadSiteDef(resolve(dir, "site.json"))).site!;
  expect(site.list?.date).toBe("time");
  const report = JSON.parse(await readFile(resolve(dir, "pre-research.json"), "utf8"));
  expect(report.proposals[0]).toMatchObject({
    listCandidates: [{ list: raw }],
    inferredList: site.list,
    evidence: { withDate: 2 },
  });
});
