// 集約の中身を決める（ファイルは読まない）：サイトごとの状態、件数、まとめの文面
import { type } from "arktype";
import { SURVEY_SITE_CODE_PATTERN } from "./results.ts";

/** 対象サイトの一覧（survey_results/sites.json）の1件。調査スキルの入力と同じ項目。 */
const surveyTargetSchema = type({
  code: type(SURVEY_SITE_CODE_PATTERN),
  name: "string",
  url: "string",
  seeds: "string[] >= 1",
  groupNo: "number",
  publisherOrder: "number",
});
export const surveyTargetsSchema = surveyTargetSchema.array();
export type SurveyTarget = typeof surveyTargetSchema.infer;

/** 調査スキルが書く _status.json のうち、集約で使う項目。 */
const statusSchema = type({
  status: "'done' | 'aborted'",
  "verdict?": "string",
  "category?": "string",
  "checkRuns?": "number",
  "notes?": "string[]",
});

/** checks.json のうち、集約で使う項目。 */
const checksSchema = type({ verdict: "'ok' | 'warn' | 'ng'" });

/**
 * 中断のカテゴリのうち、上のモデルでやり直しても変わらないもの（サイト・seed・クローラ本体の側の理由）。
 * これ以外の中断（セレクタを決められない、予算切れ、取得の失敗、その他）は、やり直しの対象にする。
 */
const FINAL_ABORT_CATEGORIES = new Set([
  "INPUT_MISSING",
  "NOT_FOUND",
  "ACCESS_DENIED",
  "LOGIN_REQUIRED",
  "NEEDS_BROWSER",
  "SEED_NOT_LIST",
  "PARENT_LIST",
  "CRAWLER_UNSUPPORTED",
]);

/**
 * 1サイトの状態を、成果物から決める。子のエージェントの返事ではなく、ファイルを正とする。
 * - `done`：_status.json が done で、検査の結果（checks.json）が ok か warn
 * - `aborted`：_status.json が aborted。カテゴリによって、やり直すか（`retry`）が決まる
 * - `inconsistent`：done と書かれているのに、検査の結果がない・ng（子が検査を通さずに終えた）。やり直す
 * - `missing`：_status.json がない（未実行か、途中で止まった）。やり直す
 */
export function siteRow(target: SurveyTarget, files: SiteFiles): SiteRow {
  const base = { code: target.code, name: target.name, hasReport: files.hasReport };
  const status = statusSchema(files.status);
  const checks = checksSchema(files.checks);
  const checkVerdict = checks instanceof type.errors ? null : checks.verdict;

  // _status.json がない・読めない：未実行か、途中で止まった
  if (status instanceof type.errors) {
    return { ...base, state: "missing", detail: "", retry: true, checkRuns: null, notes: [] };
  }
  const rest = { checkRuns: status.checkRuns ?? null, notes: status.notes ?? [] };

  // 中断：カテゴリが「やり直しても変わらない」ものなら、そこで確定する
  if (status.status === "aborted") {
    const category = status.category ?? "OTHER";
    const retry = !FINAL_ABORT_CATEGORIES.has(category);
    return { ...base, ...rest, state: "aborted", detail: category, retry };
  }

  // 完了と書かれているのに、検査の結果がない・ng：定義が検査を通っていない
  if (checkVerdict === null || checkVerdict === "ng") {
    const detail = checkVerdict === null ? "検査の結果なし" : "検査が ng";
    return { ...base, ...rest, state: "inconsistent", detail, retry: true };
  }
  return { ...base, ...rest, state: "done", detail: checkVerdict, retry: false };
}

/** 状態ごとの件数。`total` は一覧の件数で、`done + aborted + inconsistent + missing` と一致する。 */
export function countSites(rows: SiteRow[]): SiteCounts {
  const count = (state: SiteRow["state"]) => rows.filter((row) => row.state === state).length;
  const abortedByCategory: Record<string, number> = {};
  for (const row of rows.filter((row) => row.state === "aborted")) {
    abortedByCategory[row.detail] = (abortedByCategory[row.detail] ?? 0) + 1;
  }
  return {
    total: rows.length,
    done: count("done"),
    doneOk: rows.filter((row) => row.state === "done" && row.detail === "ok").length,
    doneWarn: rows.filter((row) => row.state === "done" && row.detail === "warn").length,
    aborted: count("aborted"),
    abortedByCategory,
    inconsistent: count("inconsistent"),
    missing: count("missing"),
    retry: rows.filter((row) => row.retry).map((row) => row.code),
    reports: rows.filter((row) => row.hasReport).length,
  };
}

/** まとめ（Markdown）の文面。 */
export function buildSummaryMarkdown({ rows, counts, unlisted }: SummaryInput): string {
  const stateNames = {
    done: "完了",
    aborted: "中断",
    inconsistent: "不整合",
    missing: "未実行",
  };
  const lines = rows.map((row) =>
    [
      row.code,
      row.name,
      stateNames[row.state],
      row.detail,
      row.checkRuns ?? "",
      row.hasReport ? "あり" : "",
      row.retry ? "やり直す" : "",
      row.notes.join(" / ").replaceAll("|", "｜"),
    ].join(" | "),
  );
  const categories = Object.entries(counts.abortedByCategory)
    .map(([category, n]) => `${category} ${n}`)
    .join("、");
  return [
    "# 調査のまとめ",
    "",
    `- 対象：${counts.total} 件`,
    `- 完了：${counts.done} 件（ok ${counts.doneOk}、warn ${counts.doneWarn}）`,
    `- 中断：${counts.aborted} 件${categories === "" ? "" : `（${categories}）`}`,
    `- 不整合：${counts.inconsistent} 件、未実行：${counts.missing} 件`,
    `- やり直す：${counts.retry.length} 件`,
    `- 資料あり：${counts.reports} 件`,
    ...(unlisted.length === 0 ? [] : [`- 一覧にないディレクトリ：${unlisted.join("、")}`]),
    "",
    "| コード | サイト名 | 状態 | 結果・カテゴリ | 検査の回数 | 資料 | 次の手 | メモ |",
    "|---|---|---|---|---|---|---|---|",
    ...lines.map((line) => `| ${line} |`),
    "",
  ].join("\n");
}

/** 1サイト分の成果物（読めたもの）。 */
export type SiteFiles = {
  /** _status.json の中身。なければ null */
  status: unknown;
  /** checks.json の中身。なければ null */
  checks: unknown;
  hasSiteJson: boolean;
  hasReport: boolean;
};

export type SiteRow = {
  code: string;
  name: string;
  state: "done" | "aborted" | "inconsistent" | "missing";
  /** done なら検査の結果（ok / warn）、aborted ならカテゴリ、inconsistent なら理由 */
  detail: string;
  /** 上のモデルでやり直す対象か */
  retry: boolean;
  checkRuns: number | null;
  notes: string[];
  hasReport: boolean;
};

export type SiteCounts = {
  total: number;
  done: number;
  doneOk: number;
  doneWarn: number;
  aborted: number;
  abortedByCategory: Record<string, number>;
  inconsistent: number;
  missing: number;
  /** やり直すサイトのコード */
  retry: string[];
  /** 資料（report.pdf）があるサイトの数 */
  reports: number;
};

type SummaryInput = { rows: SiteRow[]; counts: SiteCounts; unlisted: string[] };
