import { csvLine } from "./csv.ts";
import type { CrawlList } from "../shared/crawl-site.ts";
import type { ListItem } from "../src/items.ts";
import { extractRows } from "../src/selectors.ts";
import { listDifferences } from "./ml/differences.ts";

// 旧定義が読めない場合も、新しい案と未確認の理由は本調査に渡す。
function comparePrevious(page: Document, date: string, previous: CrawlList, items: ListItem[]) {
  if (
    !previous.articleLink ||
    previous.childLists ||
    previous.rowAsArticle ||
    previous.pageAsArticle
  )
    return { skipped: "通常の記事リンク一覧と異なるため比較対象外" };
  try {
    const old = extractRows(page, previous, date).items;
    const [{ leftRank, rightRank, ...diff }] = listDifferences([old, items]);
    return { oldCount: old.length, ...diff };
  } catch (error) {
    return { skipped: error instanceof Error ? error.message : String(error) };
  }
}

export function listEvidence(
  page: Document,
  crawlDate: string,
  items: ListItem[],
  nextPageUrl: string | null,
  previous?: CrawlList,
) {
  return {
    crawlDate,
    count: items.length,
    withTitle: items.filter((item) => item.listTitleNorm).length,
    withDate: items.filter((item) => item.siteDate).length,
    nextPageUrl,
    samples: items
      .slice(0, 3)
      .map(({ url, listTitleNorm, siteDate }) => ({ url, title: listTitleNorm, date: siteDate })),
    previousVsProposal: previous ? comparePrevious(page, crawlDate, previous, items) : undefined,
  };
}

type ReviewEntry = {
  code: string;
  name: string;
  seed: string;
  rank: number;
  reason?: string;
  review: string[];
  evidence: ReturnType<typeof listEvidence> | null;
};

const labels: Record<string, string> = {
  disjoint: "重複なし",
  partial: "一部重複",
  leftSuperset: "元の一部が抜ける",
  rightSuperset: "提案で増える",
  orderOnly: "順序違い",
  same: "一致",
};

export function reviewCsv(queue: ReviewEntry[]) {
  const columns = [
    "確認順",
    "コード",
    "サイト名",
    "一覧URL",
    "提案順位",
    "選択理由",
    "照合キー",
    "元件数",
    "提案件数",
    "元だけのURL例",
    "提案だけのURL例",
    "共通URLで題名・日付が異なる件数",
    "題名あり",
    "日付あり",
    "次ページURL",
    "確認事項",
  ];
  const rows = queue.map(({ code, name, seed, rank, reason, review, evidence: e }) => {
    const previous = e?.previousVsProposal;
    const diff = previous && "keyRelation" in previous ? previous : undefined;
    const priority = !diff ? 2 : diff.keyRelation === "same" ? 3 : 1;
    const note = previous && "skipped" in previous ? previous.skipped : undefined;
    const line = csvLine(
      columns.length,
      priority,
      code,
      name,
      seed,
      rank,
      reason,
      diff ? labels[diff.keyRelation] : "未比較",
      diff?.oldCount,
      e?.count,
      diff?.onlyLeft.examples[0]?.url,
      diff?.onlyRight.examples[0]?.url,
      diff?.changedMetadata,
      e?.withTitle,
      e?.withDate,
      e?.nextPageUrl,
      [...review, note].filter(Boolean).join(" ／ "),
    );
    return { priority, line };
  });
  return (
    "\uFEFF" +
    csvLine(columns.length, ...columns) +
    rows
      .sort((a, b) => a.priority - b.priority)
      .map((row) => row.line)
      .join("")
  );
}
