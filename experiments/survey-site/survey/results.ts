// 調査の成果物（survey_results/{code}/）の置き場所と、その中のファイルの読み方・形
import { readFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { type CrawlSite, crawlSiteSchema } from "../shared/crawl-site.ts";
import { type } from "arktype";
import type { Finding, Judgement } from "./judge.ts";
import type { SiteObservation } from "./observe.ts";

/** 調査の成果物を置くディレクトリ（survey_results）。 */
export const RESULTS_DIR =
  process.env.SURVEY_RESULTS_DIR ??
  resolve(dirname(fileURLToPath(import.meta.url)), "../survey_results");

/**
 * 調査で使うサイトコードの形式。対象サイトの一覧の `G{グループ}-{連番3桁}` と、本番の `C-{連番3桁}` の両方を受け付ける。
 * 調査の成果物は、設計書の改訂（11/20）で本番のコードが `C-{連番3桁}` になる前のコードで置いている。
 */
export const SURVEY_SITE_CODE_PATTERN = /^(?:G\d-\d{3}|C-\d{3})$/;

/** 検証のときだけ使う、本番の形式のサイトコード（調査のコードは本番の形式に合わないため）。 */
const VALIDATION_SITE_CODE = "C-000";

/**
 * 取得定義のファイルを読み、今の形に読み替えてから、スキーマで検証する。
 * 調査の site.json は、設計書の改訂（11/20）より前の項目名（`enabled`・`baselineOnFirstCrawl`・`groupNo`）で書いてあるので、
 * `isEnabled`・`isFirstCrawlBaseline` に読み替え、`groupNo` は除く。サイトコードは調査のコードのまま返す。
 *
 * @param path site.json のパス
 * @returns 検証に失敗したときは `site` が null で、`errors` に失敗の文面
 * @throws Error ファイルがない、JSON として読めないとき
 */
export async function loadSiteDef(path: string): Promise<LoadedSiteDef> {
  const json: unknown = JSON.parse(await readFile(path, "utf8"));
  return parseSiteDef(json);
}

export function parseSiteDef(json: unknown): LoadedSiteDef {
  const current = toCurrentSiteDef(json);
  const result = crawlSiteSchema({ ...current, code: VALIDATION_SITE_CODE });
  // 検証に通った定義は、調査のサイトコードに戻して返す
  return result instanceof type.errors
    ? { site: null, errors: result.summary }
    : { site: { ...result, code: String(current.code ?? "") }, errors: "" };
}

/**
 * 設計書の改訂（11/20）より前の項目名の取得定義を、今の項目名にする。今の項目名で書いてあれば、そのまま使う。
 *
 * @param json site.json の中身
 * @returns 読み替えた取得定義（検証はしていない）。オブジェクトでなければ空のオブジェクト
 */
function toCurrentSiteDef(json: unknown): Record<string, unknown> {
  // オブジェクトでなければ、検証で失敗させる
  if (typeof json !== "object" || json === null || Array.isArray(json)) {
    return {};
  }
  const {
    enabled,
    baselineOnFirstCrawl,
    groupNo: _groupNo,
    ...rest
  } = json as Record<string, unknown>;
  // 古い項目名の値は、今の項目名に書いた値がないときだけ使う
  return {
    ...(enabled === undefined ? {} : { isEnabled: enabled }),
    ...(baselineOnFirstCrawl === undefined ? {} : { isFirstCrawlBaseline: baselineOnFirstCrawl }),
    ...rest,
  };
}

/**
 * 検査の結果（checks.json）を読む。
 *
 * @throws Error ファイルがない（検査をまだ実行していない）、JSON として読めないとき
 */
export async function loadChecks(path: string): Promise<ChecksFile> {
  const checks: ChecksFile = JSON.parse(await readFile(path, "utf8"));
  return checks;
}

export type LoadedSiteDef = { site: CrawlSite; errors: "" } | { site: null; errors: string };

/** 検査の結果（`crawlDate` を除く）。 */
export type CheckReport = {
  siteCode: string;
  /** 取得に使ったプロキシ。取得していなければ null */
  proxy: string | null;
  verdict: "ok" | "warn" | "ng";
  findings: Finding[];
  feedComparisons: Judgement["feedComparisons"];
  observation: SiteObservation | null;
};

/** checks.json の中身。 */
export type ChecksFile = CheckReport & {
  /** 検査した日（JST、`YYYY-MM-DD`） */
  crawlDate: string;
};
