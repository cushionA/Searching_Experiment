// npm run survey:check -- G1-001 [--live] [--feed URL]... [--list URL]... [--samples 3]
// 既定は保存ページだけで検査する。--live は未保存の URL も取得する。
//
// 流れ：
//   survey_results/{code}/site.json（調べる取得定義）を読む
//     → スキーマで検証する（失敗なら、取得せずに `definition_invalid` を返す）
//     → 観測する（observe.ts：seed と見本の記事を、実験用のコードで取得・抽出する）
//     → 判定する（judge.ts：指摘と総合の結果）
//     → survey_results/{code}/checks.json に書き、要約（総合の結果と指摘）を標準出力に JSON で出す
//
// 終了コード：検査を最後まで行えたら 0（総合の結果が ng でも 0。結果は JSON で見る）。入力の誤り・予期しない失敗は 1
import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { siteForSeed, type CrawlSite } from "../shared/crawl-site.ts";
import { openPages } from "../src/pages.ts";
import { judgeSite } from "./judge.ts";
import { type ObserveOptions, observeSite } from "./observe.ts";
import { type CheckReport, loadSiteDef, RESULTS_DIR, SURVEY_SITE_CODE_PATTERN } from "./results.ts";

/** seed ごとに読む見本の記事の数の既定値。 */
const DEFAULT_SAMPLES_PER_SEED = 3;

try {
  const args = readArgs(process.argv.slice(2));
  const siteDir = resolve(RESULTS_DIR, args.siteCode);
  const context = await openPages(resolve(siteDir, "work"), args.live);
  const { crawlDate } = context;
  const loaded = await loadSiteDef(resolve(siteDir, "site.json"));
  const errors = loaded.site ? validatePort(loaded.site, args.siteCode) : loaded.errors;
  let report: CheckReport;
  if (!loaded.site || errors) {
    report = invalidDefinitionReport(args.siteCode, errors);
  } else {
    const site = loaded.site;
    const observation = await observeSite({ site, context, crawlDate, options: args.options });
    report = {
      siteCode: site.code,
      proxy: args.live ? "環境設定" : null,
      ...judgeSite({ site, observation }),
      observation,
    };
  }

  // 2. 結果を書き、要約を標準出力に出す
  const checksPath = resolve(siteDir, "checks.json");
  await mkdir(siteDir, { recursive: true });
  await writeFile(checksPath, `${JSON.stringify({ crawlDate, ...report }, null, 2)}\n`);
  console.log(
    JSON.stringify({ verdict: report.verdict, findings: report.findings, checksPath }, null, 2),
  );
} catch (error) {
  // 入力の誤り・予期しない失敗：調査スキルが見分けられるよう、標準出力に JSON で出して 1 で終える
  console.log(
    JSON.stringify({
      verdict: "error",
      error: error instanceof Error ? error.message : String(error),
    }),
  );
  process.exitCode = 1;
}

// 未対応の設定で誤って ok を出さない。
function validatePort(site: CrawlSite, code: string): string {
  if (site.code !== code) return "site.json の code とディレクトリ名が一致しません";
  const lists = site.seeds.map((seed) => siteForSeed(site, seed.url).list);
  if (
    [site.browser, site.detail.browser, ...lists.map((list) => list?.browser)].some(
      (browser) => browser && browser !== "axios",
    ) ||
    site.detail.waitFor
  ) {
    return "ブラウザ描画は未対応です（NEEDS_BROWSER）";
  }
  if (site.handler || site.proxy === "nimble" || lists.some((list) => list?.watchPdfContent)) {
    return "handler・nimble・watchPdfContent は未対応です";
  }
  return "";
}

/** 取得定義の形式が不正なときの結果。 */
function invalidDefinitionReport(siteCode: string, errors: string): CheckReport {
  return {
    siteCode,
    proxy: null,
    verdict: "ng",
    findings: [{ check: "definition_invalid", level: "ng", target: "site.json", message: errors }],
    feedComparisons: [],
    observation: null,
  };
}

/**
 * コマンドの引数を読む。
 *
 * @throws Error サイトコードがない・形式が違うとき、`--samples` が 1〜3 の整数でないとき
 */
function readArgs(argv: string[]): Args {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      live: { type: "boolean", default: false },
      feed: { type: "string", multiple: true, default: [] },
      list: { type: "string", multiple: true, default: [] },
      samples: { type: "string", default: String(DEFAULT_SAMPLES_PER_SEED) },
    },
  });
  const siteCode = positionals[0] ?? "";
  if (positionals.length !== 1 || !SURVEY_SITE_CODE_PATTERN.test(siteCode)) {
    throw new Error(`サイトコード（G1-001 の形式）を指定してください: ${siteCode}`);
  }
  const samplesPerSeed = Number(values.samples);
  if (!Number.isInteger(samplesPerSeed) || samplesPerSeed < 1 || samplesPerSeed > 3) {
    throw new Error(`--samples は 1〜3 の整数で指定してください: ${values.samples}`);
  }
  return {
    siteCode,
    live: values.live,
    options: {
      samplesPerSeed,
      feedUrls: values.feed,
      listUrls: values.list,
    },
  };
}

type Args = { siteCode: string; live: boolean; options: ObserveOptions };
