import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { loadChecks, loadSiteDef } from "../survey/results.ts";
import { learnDetail } from "./detail.ts";
import { grams, overlap, type Sample } from "./dom.ts";
import { experiment } from "./experiment.ts";
import { generate } from "./generator.ts";
import { rebuild } from "./rebuild.ts";
import { replay } from "./replay.ts";

let output: string;
beforeEach(async () => {
  output = await mkdtemp(resolve(tmpdir(), "automatic-site-"));
  vi.stubGlobal(
    "fetch",
    vi.fn(() => {
      throw Error("通信禁止");
    }),
  );
});
afterEach(async () => {
  expect(fetch).not.toHaveBeenCalled();
  vi.unstubAllGlobals();
  await rm(output, { recursive: true, force: true });
});

const work = resolve(import.meta.dirname, "../fixtures/news/work");
it("既存 site.json なしで HTML 一覧と記事を推定し従来の検査に通す", async () => {
  const seed = "https://city.example/news/{yyyy}/";
  const result = await generate({ work, output, seed, code: "G1-001" });
  expect(result.listComparison).toBe("list-comparison.json");
  const comparison = JSON.parse(
    await readFile(resolve(result.dir, result.listComparison!), "utf8"),
  );
  expect(comparison).toMatchObject({
    seed,
    listCandidates: expect.any(Array),
    listDiffs: expect.any(Array),
  });
  expect(comparison).toHaveProperty("generatedUrlRank");
  expect(result.site.seeds).toEqual([{ url: seed, format: "html" }]);
  expect(result.review).toContain("記事が1件のみ");
  const { site } = await loadSiteDef(resolve(result.dir, "site.json"));
  expect(site?.detail.exclude).toContain("h1");
  const checks = await loadChecks(resolve(result.dir, "checks.json"));
  expect(checks.verdict).toBe("ok");
  expect(checks.observation?.seeds[0].items).toHaveLength(2);
  expect(checks.observation?.articles[1].outcome).toBe("pdf");
  expect(JSON.parse(await readFile(resolve(result.dir, "template.json"), "utf8"))).toEqual(
    result.template,
  );
});
it("RSS は一覧セレクタを生成せず、同じ書式の過去の定義を再利用する", async () => {
  const args = { work, output, seed: "https://city.example/feed", code: "C-002" };
  const first = await generate(args);
  const second = await generate({ ...args, previous: first.template });
  expect(first.site.list).toBeUndefined();
  expect(first.listComparison).toBeUndefined();
  expect(first.site.seeds[0].format).toBe("rss");
  expect(second.method).toBe("reuse");
  expect(second.dir).not.toBe(first.dir);
  expect(second.verdict).toBe("warn");
});
it("見本に含めなかった2記事で誤一致と修復を検証する", async () => {
  const {
    cases: [initial, stale, repaired],
  } = await experiment(output);
  expect(initial.selector).not.toMatch(/post-\d/);
  expect(repaired.method).toBe("similo");
  expect(stale.scores).toHaveLength(2);
  expect(stale.scores.every((s) => s.count === 1 && !s.body && s.noise)).toBe(true);
  for (const result of [initial, repaired]) {
    expect(result.listCorrect).toBe(true);
    expect(
      result.scores.every((s) => s.body && s.title && s.count === 1 && !s.noise && !s.missingEnd),
    ).toBe(true);
  }
}, 15000);
function sample(id: number): Sample {
  return {
    url: "https://example.org/news/" + id,
    html: `<title>広報${id}</title><h1>広報${id}</h1>
    <main><div id="post-${id}" class="story"><p>${"記事の文章".repeat(50)}</p></div></main>`,
  };
}
it("別ホスト、本文なし、壊れた一覧では成功にしない", async () => {
  expect(() =>
    learnDetail([sample(123), { ...sample(124), url: "https://other.example/" }]),
  ).toThrow(/origin/);
  expect(() => learnDetail([{ ...sample(123), html: "<h1>ログイン</h1>" }])).toThrow();
  await expect(
    generate({ work, output, code: "G1-001", seed: "https://city.example/no" }),
  ).rejects.toThrow(/未保存/);
});
it("低い構造一致度なら Defuddle で再推定し、同じ本文しかないときは要確認にする", () => {
  const samples = [sample(123), sample(124)];
  const first = learnDetail(samples);
  expect(first.review).toContain("記事間の共通テキストが多い");
  const previous = structuredClone(first.template);
  previous.fingerprint.length *= 8;
  const next = learnDetail(samples, previous);
  expect(next.method).toBe("defuddle-fallback");
});
it("本文の欠落と異物の混入を別々に検出し、空出力も集計する", () => {
  const text = grams("東京都は本日、発表しました。");
  const extra = grams("東京都は本日、発表しました。関連記事を読む");
  expect(overlap(text, extra).precision).toBe(1);
  expect(overlap(text, extra).recall).toBeLessThan(1);
  expect(overlap(extra, text).precision).toBeLessThan(1);
  expect(overlap(grams(""), text).f1).toBe(0);
});

it("除外候補と本文が同じクラスを共有しても本文を消さない", () => {
  const source = sample(432);
  const story = "記事の文章".repeat(50);
  source.html = `<h1>記事</h1><article><div class="block"><p>${story}</p></div><div class="block">バナー</div></article>`;
  const { template } = learnDetail([source], undefined, [
    { selector: "article", title: "記事", text: story, removed: new Set(["バナー"]) },
  ]);
  expect(template.detail.exclude).not.toContain(".block");
  expect(template.fingerprint.length).toBeGreaterThanOrEqual(story.length);
});
it("記事固有の ID を避け、元の要素が消えたあとも本文を探す", () => {
  const a = sample(123);
  const first = learnDetail([a]);
  expect(first.template.detail.body?.join("")).not.toContain("123");
  const updated = {
    ...a,
    html: a.html
      .replace('div id="post-123" class="story"', 'section class="new-content"')
      .replace("</div>", "</section>"),
  };
  const next = learnDetail([updated], first.template);
  expect(next.template.detail.body?.[0]).not.toBe(".story");
  expect(next.template.fingerprint.length).toBeGreaterThan(200);
});

it("指定した比較ページと一覧だけで候補を絞り、記事検査と比較の根拠を保存する", async () => {
  const seed = "https://city.example/news/";
  const reference = seed + "101";
  const result = await generate({
    seed,
    reference,
    output,
    code: "G1-001",
    work: resolve(import.meta.dirname, "../fixtures/distinct/work"),
  });
  expect(result.site.list?.item).toBe("#block-b > li");
  expect(result.verdict).toBe("ok");
  const checks = await loadChecks(resolve(result.dir, "checks.json"));
  expect(checks.observation?.seeds[0].items.map((i) => i.url)).toEqual(
    [101, 102, 103, 104, 105, 106].map((i) => seed + i),
  );
  const report = JSON.parse(await readFile(resolve(result.dir, "generation.json"), "utf8"));
  expect(report.reference).toBe(reference);
  expect(report.listProbe.candidates[0].evidence.repeated).toBe(4);
});

it("一覧URL・定義・比較ページを渡さずに復元し、メニュー追加後も範囲が変わらない", async () => {
  const { run, results } = await replay(resolve(work, ".."), output);
  expect(results).toHaveLength(1);
  expect(results[0]).toMatchObject({
    kind: "full",
    reproduced: true,
    sameCss: false,
    seedPattern: false,
    menuStable: true,
    articles: [{ linked: true, title: true, body: true, date: true }],
  });
  const input = resolve(run, results[0].input);
  const files = await readdir(input);
  expect(files).toHaveLength(4);
  expect(
    files.every((name) => name === "pages.json" || /^[a-f0-9]{64}\.(html|xml)$/.test(name)),
  ).toBe(true);
  if (!("dir" in results[0])) throw Error(results[0].error);
  const { site } = await loadSiteDef(resolve(run, results[0].dir, "site.json"));
  expect(site?.list?.item).toBe("#news > li");
}, 15000);

it("保存HTMLを1枚ずつ入力から外し、元定義との照合は未使用記事も含めて行う", async () => {
  const first = await rebuild(resolve(import.meta.dirname, "../fixtures/distinct/work"), output);
  expect(first.site.list?.item).toBe("#block-b > li");
  const { run, results } = await replay(first.dir, output);
  expect(results[0]).toMatchObject({ kind: "full", sameCss: true, reproduced: true });
  expect(results.find((r) => r.kind === "no-list")).toHaveProperty("error");
  const held = results.filter((r) => r.kind === "held-article");
  expect(held).toHaveLength(3);
  expect(held.filter((r) => "reproduced" in r && r.reproduced)).toHaveLength(2);
  for (const trial of held) {
    const manifest = JSON.parse(await readFile(resolve(run, trial.input, "pages.json"), "utf8"));
    expect(Object.keys(manifest.pages)).not.toContain(trial.omit);
    if ("articles" in trial) {
      expect(trial).toMatchObject({ inputVerdict: "ng", fullVerdict: "ok" });
      expect(trial.articles.find((a) => a.held)).toMatchObject({
        title: true,
        body: true,
        linked: true,
      });
    }
  }
}, 20000);
