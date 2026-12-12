import { mkdir, mkdtemp, readFile, readdir, stat, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { parseArgs, isDeepStrictEqual } from "node:util";
import {
  listSchema,
  detailSchema,
  siteForSeed,
  type CrawlList,
  type CrawlSite,
} from "../shared/crawl-site.ts";
import { parseSiteDef, RESULTS_DIR, SURVEY_SITE_CODE_PATTERN } from "../survey/results.ts";
import { expandSeedUrl, openPages } from "../src/pages.ts";
import { extractListItems, extractRows } from "../src/selectors.ts";
import { inferListMetadata } from "./list-metadata.ts";
import { documentOf } from "./dom.ts";
import { listEvidence, reviewCsv } from "./pre-research.ts";

type Candidate = { list: CrawlList; count?: number; exampleKeys?: string[] };
type Ranked = {
  seed?: string;
  listCandidates?: Candidate[];
  suggestedDetail?: CrawlSite["detail"];
  originalDetail?: CrawlSite["detail"];
  listDiffs?: unknown[];
  review?: string[];
  error?: string;
};
type Selection = { rank: number; code?: string; reason?: string };
type Options = {
  base?: string;
  code?: string;
  name?: string;
  seed?: string;
  rank?: number;
  ranks?: string;
  detail?: string;
  work?: string;
  out?: string;
  preResearch?: boolean;
  metadata?: boolean;
};
type Base = Omit<CrawlSite, "isEnabled"> & {
  isEnabled?: boolean;
  enabled?: boolean;
  groupNo?: number;
};
const readJson = async (path: string) => JSON.parse(await readFile(path, "utf8"));
const listOnly = listSchema.onUndeclaredKey("delete");
const detailOnly = detailSchema.onUndeclaredKey("delete");

// survey:suggest と list-comparison.json は単体JSON、survey:diff はJSONL。
async function reports(path: string): Promise<Ranked[]> {
  const text = (await readFile(path, "utf8")).trim();
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    data = text
      .split(/\r?\n/)
      .filter(Boolean)
      .map((line) => JSON.parse(line));
  }
  return Array.isArray(data) ? data : [data];
}

async function bases(path: string): Promise<Base[]> {
  if (!(await stat(path)).isDirectory()) {
    const data = await readJson(path);
    return Array.isArray(data) ? data : [data];
  }
  const sites: Base[] = [];
  for (const entry of await readdir(path, { withFileTypes: true })) {
    if (!entry.isDirectory() || !SURVEY_SITE_CODE_PATTERN.test(entry.name)) continue;
    const site = await readJson(resolve(path, entry.name, "site.json"));
    if (site.code !== entry.name) throw Error("サイトコード不一致 " + entry.name);
    sites.push(site);
  }
  return sites;
}

function draft(code: string, seed: string, name?: string): Base {
  const url = new URL(seed);
  return {
    code,
    name: name ?? url.hostname,
    url: url.origin + "/",
    publisherOrder: 1,
    ...(code.startsWith("G") ? { groupNo: Number(code[1]), enabled: false } : { isEnabled: false }),
    seeds: [{ url: seed, format: "html" }],
    browser: "axios",
    proxy: "internal",
    detail: { title: "h1" },
  };
}

type Picked = {
  seed: string;
  rank: number;
  selected: Candidate;
  report: Ranked;
  previousList?: CrawlList;
  reason?: string;
  evidence?: ReturnType<typeof listEvidence>;
  list: CrawlList;
  detail?: CrawlSite["detail"];
  review: string[];
};

// list は項目ごとに継承される。候補にない旧セレクタを復活させないように展開する。
function materialize(base: Base, picks: Picked[]) {
  const site = structuredClone(base);
  const details = picks.map((p) => p.detail).filter((d) => d !== undefined);
  if (details.some((d) => !isDeepStrictEqual(d, details[0])))
    throw Error("サイト共通の本文候補が競合 " + site.code);
  if (details.length) {
    const { title, body, exclude, date, ...settings } = site.detail ?? {};
    site.detail = { ...settings, ...details[0] };
  }
  for (const seed of site.seeds) {
    const prior = { ...site.list, ...seed.list };
    const chosen = picks.find((p) => p.seed === seed.url);
    if (chosen) {
      const { browser, maxPages, ...old } = prior;
      chosen.previousList = prior;
      seed.list = {
        ...(browser ? { browser } : {}),
        ...(maxPages ? { maxPages } : {}),
        ...chosen.list,
      };
      const removed = Object.keys(old).filter((k) => !Object.hasOwn(chosen.list, k));
      if (removed.length) chosen.review.push("旧一覧設定から外れる項目 " + removed.join(", "));
      if (chosen.list.keepFragment && !site.detail?.fragmentSection)
        chosen.review.push("節単位の本文取得を確認");
    } else if (site.list) seed.list = prior;
  }
  delete site.list;
  const first = site.seeds[0].list;
  if (first && site.seeds.every((s) => isDeepStrictEqual(first, s.list))) {
    site.list = first;
    for (const seed of site.seeds) delete seed.list;
  }
  return site;
}

// 選択時に記録した件数・URL例を確認し、さらに継承を反映した定義で全行を照合する。
async function verify(
  pages: Awaited<ReturnType<typeof openPages>>,
  site: CrawlSite,
  pick: Picked,
  previous?: CrawlList,
) {
  const { seed, list, selected } = pick;
  const { crawlDate } = pages;
  const saved = await pages.get(expandSeedUrl(seed, crawlDate));
  if (saved.status !== 200 || !saved.text || saved.pdf) throw Error("保存HTMLが必要です " + seed);
  const page = documentOf({ url: saved.url, html: saved.text });
  try {
    const { items } = extractRows(page, list, crawlDate);
    if (
      !items.length ||
      (selected.count !== undefined && items.length !== selected.count) ||
      selected.exampleKeys?.some((key, i) => items[i]?.urlKey !== key)
    )
      throw Error("保存HTMLと候補の件数・URL例が一致しません " + seed);
    const actual = extractListItems({
      site: siteForSeed(site, seed),
      page,
      pageUrl: saved.url,
      crawlDate,
    });
    if (!isDeepStrictEqual(actual.items, items))
      throw Error("出力定義の抽出結果が候補と異なります " + seed);
    return listEvidence(page, crawlDate, actual.items, actual.nextPageUrl, previous);
  } finally {
    page.defaultView?.close();
  }
}

export async function bake(input: string, opts: Options = {}) {
  const { base, code, rank = 1, detail, seed, work, out = RESULTS_DIR } = opts;
  if (!base && !code) throw Error("既存定義の --base または新規の --code が必要です");
  if (detail && !["suggested", "original", "keep"].includes(detail))
    throw Error("--detail は suggested / original / keep");
  if (opts.rank !== undefined && opts.ranks !== undefined)
    throw Error("--rank と --ranks は併用できません");
  const sites = base ? await bases(base) : [];
  const selections: Record<string, number | Selection> | undefined = opts.ranks
    ? await readJson(opts.ranks)
    : undefined;
  if (opts.ranks && (!selections || typeof selections !== "object" || Array.isArray(selections)))
    throw Error("順位指定はURLをキーにしたJSONオブジェクトです");
  const groups = new Map<string, { base: Base; picks: Picked[] }>();
  const seen = new Set<string>();
  const pages = work ? await openPages(work, false) : undefined;
  if (opts.metadata && !pages) throw Error("--metadata には --work が必要です");
  const rows = await reports(input);
  for (const row of rows) {
    const url = row.seed ?? (rows.length === 1 ? seed : undefined);
    if (!url || typeof url !== "string")
      throw Error("候補の seed が必要です。旧版の単体JSONは --seed で指定してください");
    if (seed && url !== seed) continue;
    if (selections && !Object.hasOwn(selections, url)) continue;
    if (seen.has(url)) throw Error("候補のseedが重複 " + url);
    seen.add(url);
    const value = selections ? selections[url] : rank;
    const pick = typeof value === "number" ? { rank: value } : value;
    if (!Number.isInteger(pick?.rank) || pick.rank < 1) throw Error("順位は1以上の整数 " + url);
    if (row.error || !Array.isArray(row.listCandidates))
      throw Error(url + " " + (row.error ?? "listCandidates が必要です"));
    const selected = row.listCandidates[pick.rank - 1];
    if (!selected) throw Error("候補の範囲外 " + url + " " + pick.rank + "位");
    let list = listOnly.assert(selected.list);
    if (!list.articleLink || list.rowAsArticle || list.pageAsArticle || list.childLists)
      throw Error("記事リンクの一覧候補が必要です " + url);
    if (opts.metadata && pages) {
      const saved = await pages.get(expandSeedUrl(url, pages.crawlDate));
      if (!saved.text || saved.pdf || saved.status !== 200)
        throw Error("保存HTMLが必要です " + url);
      const page = documentOf({ url: saved.url, html: saved.text });
      try {
        list = inferListMetadata(page, list, pages.crawlDate);
      } finally {
        page.defaultView?.close();
      }
    }
    const target = pick.code ?? code;
    if (code && code !== target) throw Error("サイトコード指定が競合 " + url);
    const matches = base
      ? sites.filter(
          (s) =>
            (!target || s.code === target) &&
            s.seeds.some((t) => t.url === url && t.format === "html"),
        )
      : [draft(code!, url, opts.name)];
    if (matches.length !== 1)
      throw Error(
        "元定義のHTML seedを一意に特定できません " +
          url +
          " " +
          matches.map((s) => s.code).join(", "),
      );
    const site = matches[0];
    if (typeof site.code !== "string" || !SURVEY_SITE_CODE_PATTERN.test(site.code))
      throw Error("サイトコードが不正 " + site.code);
    const group = groups.get(site.code) ?? { base: site, picks: [] };
    if (group.base !== site)
      throw Error(
        "同じコードの定義が複数あります。新規作成は1一覧ずつ指定してください " + site.code,
      );
    const review: string[] = [];
    let body;
    if (detail === "original") body = detailOnly.assert(row.originalDetail);
    if (detail === "suggested" || (!base && !detail && row.suggestedDetail))
      body = detailOnly.assert(row.suggestedDetail);
    if (!base && !body) review.push("本文未設定。仮の見出し h1 のみ");
    if (body && site.seeds.length > 1) review.push("本文設定は他のseedにも適用");
    if (list.articleUrlSource === "data-href") review.push("data-href は実験版の拡張");
    group.picks.push({
      seed: url,
      rank: pick.rank,
      selected,
      report: row,
      reason: pick.reason,
      list,
      detail: body,
      review,
    });
    groups.set(site.code, group);
  }
  if (selections)
    for (const url of Object.keys(selections))
      if (!seen.has(url)) throw Error("指定したseedの候補がありません " + url);
  if (!groups.size) throw Error("出力できる候補がありません");
  const files = [];
  for (const { base, picks } of groups.values()) {
    const site = materialize(base, picks);
    const checked = parseSiteDef(site);
    if (!checked.site) throw Error(site.code + " " + checked.errors);
    if (pages) {
      for (const pick of picks) {
        const prior = opts.preResearch && opts.base ? pick.previousList : undefined;
        pick.evidence = await verify(pages, checked.site, pick, prior);
      }
    }
    files.push(site);
  }
  await mkdir(out, { recursive: true });
  const root = await mkdtemp(resolve(out, opts.preResearch ? "pre-research-" : "bake-"));
  const manifest = [];
  const queue = [];
  for (const site of files) {
    const dir = resolve(root, site.code);
    await mkdir(dir);
    await writeFile(resolve(dir, "site.json"), JSON.stringify(site, null, 2) + "\n");
    const { picks } = groups.get(site.code)!;
    if (opts.preResearch) {
      const urls = pages
        ? picks.flatMap((p) => [
            expandSeedUrl(p.seed, pages.crawlDate),
            ...(p.evidence?.samples.map((item) => item.url) ?? []),
          ])
        : [];
      const savedUrls = await pages?.copySaved(urls, resolve(dir, "work"));
      const handoff = {
        code: site.code,
        stage: "pre-research",
        status: "pending",
        detailSource: picks.some((p) => p.detail)
          ? detail === "original"
            ? "originalDetail"
            : "suggestedDetail"
          : base
            ? "inherited"
            : "placeholder",
        savedUrls,
        untouchedSeeds: site.seeds
          .filter((s) => !picks.some((p) => p.seed === s.url))
          .map((s) => s.url),
        proposals: picks.map((p) => ({
          seed: p.seed,
          rank: p.rank,
          reason: p.reason,
          inferredList: opts.metadata ? p.list : undefined,
          previousList: base ? p.previousList : undefined,
          evidence: p.evidence ?? null,
          review: p.review,
          candidateReview: p.report.review,
          listCandidates: p.report.listCandidates,
          listDiffs: p.report.listDiffs,
        })),
      };
      for (const proposal of handoff.proposals)
        queue.push({ code: site.code, name: site.name, ...proposal });
      await writeFile(resolve(dir, "pre-research.json"), JSON.stringify(handoff, null, 2) + "\n");
    }
    for (const { seed, rank, review } of picks)
      manifest.push({ code: site.code, seed, rank, review });
  }
  if (opts.preResearch) await writeFile(resolve(root, "review.csv"), reviewCsv(queue));
  await writeFile(resolve(root, "selection.json"), JSON.stringify(manifest, null, 2) + "\n");
  return {
    root,
    sites: files.length,
    seeds: manifest.length,
    review: manifest.filter((p) => p.review.length).length,
  };
}

if (import.meta.main) {
  try {
    const { values, positionals } = parseArgs({
      allowPositionals: true,
      options: {
        base: { type: "string" },
        code: { type: "string" },
        name: { type: "string" },
        seed: { type: "string" },
        rank: { type: "string" },
        ranks: { type: "string" },
        detail: { type: "string" },
        work: { type: "string" },
        out: { type: "string" },
        "pre-research": { type: "boolean" },
        metadata: { type: "boolean" },
      },
    });
    if (positionals.length !== 1 || (values.rank !== undefined && values.ranks !== undefined))
      throw Error(
        "npm run survey:bake -- 候補.json[l] (--base 元定義 | --code G1-001) [--rank 2 | --ranks 選択.json]",
      );
    console.log(
      JSON.stringify(
        await bake(positionals[0], {
          ...values,
          preResearch: values["pre-research"],
          rank: values.rank === undefined ? undefined : Number(values.rank),
        }),
        null,
        2,
      ),
    );
  } catch (e) {
    console.error(e instanceof Error ? e.message : String(e));
    process.exitCode = 1;
  }
}
