// 集約の入口：対象サイトの一覧と、サイトごとの調査の成果物を突き合わせて、進み具合をまとめる（LLM は使わない）
//
// 使い方（experiments/survey-site で実行）：
//   npm run survey:summary
//
// 流れ：
//   survey_results/sites.json（対象サイトの一覧）を読む
//     → サイトごとに survey_results/{code}/ の _status.json・checks.json・report.pdf を見て、状態を決める（summary.ts）
//     → survey_results/summary.json と summary.md に書き、件数を標準出力に JSON で出す
//
// 親のエージェントは、子の返事ではなくこの結果で、終わったサイト・やり直すサイトを決める。
// 終了コード：集約できたら 0。一覧がない・形式が違うときは 1
import { existsSync } from "node:fs";
import { readdir, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { RESULTS_DIR, SURVEY_SITE_CODE_PATTERN } from "./results.ts";
import {
  buildSummaryMarkdown,
  countSites,
  type SiteFiles,
  type SurveyTarget,
  siteRow,
  surveyTargetsSchema,
} from "./summary.ts";

try {
  // 1. 対象サイトの一覧を読む
  const targets = surveyTargetsSchema.assert(await readJson(resolve(RESULTS_DIR, "sites.json")));

  // 2. サイトごとの成果物を読み、状態を決める
  const rows = await Promise.all(
    targets.map(async (target) => siteRow(target, await loadSiteFiles(target))),
  );

  // 3. 一覧にないサイトコードのディレクトリを拾う（コードの打ち間違いで、別の場所に成果物ができていないか）
  const listed = new Set(targets.map((target) => target.code));
  const unlisted = (await readdir(RESULTS_DIR, { withFileTypes: true }))
    .filter((entry) => entry.isDirectory() && SURVEY_SITE_CODE_PATTERN.test(entry.name))
    .map((entry) => entry.name)
    .filter((code) => !listed.has(code));

  // 4. 結果を書き、件数を標準出力に出す
  const counts = countSites(rows);
  await writeFile(
    resolve(RESULTS_DIR, "summary.json"),
    `${JSON.stringify({ counts, unlisted, sites: rows }, null, 2)}\n`,
  );
  await writeFile(
    resolve(RESULTS_DIR, "summary.md"),
    buildSummaryMarkdown({ rows, counts, unlisted }),
  );
  console.log(JSON.stringify({ counts, unlisted }, null, 2));
} catch (error) {
  console.log(
    JSON.stringify({
      verdict: "error",
      error: error instanceof Error ? error.message : String(error),
    }),
  );
  process.exitCode = 1;
}

/** 1サイト分の成果物を読む。ファイルがなければ、その項目は null（まだ調査していない、途中で止まった）。 */
async function loadSiteFiles(target: SurveyTarget): Promise<SiteFiles> {
  const siteDir = resolve(RESULTS_DIR, target.code);
  return {
    status: await readJsonIfExists(resolve(siteDir, "_status.json")),
    checks: await readJsonIfExists(resolve(siteDir, "checks.json")),
    hasSiteJson: existsSync(resolve(siteDir, "site.json")),
    hasReport: existsSync(resolve(siteDir, "report.pdf")),
  };
}

/** @throws Error ファイルがない、JSON として読めないとき */
async function readJson(path: string): Promise<unknown> {
  return JSON.parse(await readFile(path, "utf8"));
}

/** ファイルがない・JSON として読めないときは null（書きかけのファイルで集約を止めない）。 */
async function readJsonIfExists(path: string): Promise<unknown> {
  try {
    return await readJson(path);
  } catch {
    return null;
  }
}
