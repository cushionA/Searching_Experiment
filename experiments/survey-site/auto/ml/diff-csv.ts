import type { listReport } from "./list-report.ts";
type Report = Awaited<ReturnType<typeof listReport>>;
type Diff = Report["listDiffs"][number];

const columns = [
  "一覧URL",
  "状態",
  "左順位",
  "右順位",
  "左件数",
  "右件数",
  "URLの関係",
  "共通URL数",
  "共通率",
  "初めて異なる行",
  "左のみ",
  "右のみ",
  "題名・日付の違い",
  "正規化後の関係",
  "照合キーの関係",
  "左のみの例",
  "右のみの例",
];

function line(...values: (string | number | null)[]) {
  // 見出しや題名を表計算ソフトで式として実行しない。
  const cells = Array.from({ length: columns.length }, (_, i) => {
    const text = String(values[i] ?? "").replace(/[\r\n]+/g, " ");
    return '"' + (/^\s*[=+@-]/u.test(text) ? "'" : "") + text.replaceAll('"', '""') + '"';
  });
  return cells.join(",") + "\r\n";
}

export const csvHeader = "\uFEFF" + line(...columns);
function examples(side: Diff["onlyLeft"]) {
  return side.examples
    .map((e) => [e.heading, e.date, e.title, e.url].filter(Boolean).join(" "))
    .join(" ／ ");
}
export function csvReport(seed: string, report: Report | { error: string }) {
  if ("error" in report) return line(seed, "失敗 " + report.error);
  const { listCandidates, listDiffs } = report;
  if (!listDiffs.length) return line(seed, "候補" + listCandidates.length + "件");
  return listDiffs
    .map((d) =>
      line(
        seed,
        "比較済み",
        d.leftRank,
        d.rightRank,
        listCandidates[d.leftRank - 1].count,
        listCandidates[d.rightRank - 1].count,
        d.relation,
        d.shared,
        d.overlap,
        d.firstDifferentRow,
        d.onlyLeft.count,
        d.onlyRight.count,
        d.changedMetadata,
        d.normalizedRelation,
        d.keyRelation,
        examples(d.onlyLeft),
        examples(d.onlyRight),
      ),
    )
    .join("");
}
