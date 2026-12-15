// 複数の実行結果（bench/run.ts の出力先）を同じ表で比べる。
// 使い方: node bench/compare.ts 準備ディレクトリ ラベル=出力先 [ラベル=出力先 ...] [--unseen]
// --unseen は、開発用（dev）に同じ登録ドメインがないサイトだけで集計する（同じ CMS の型を学習で見ていないもの）。
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { summarize } from "./grade.ts";
import type { Task } from "./prepare.ts";
import { familyOf } from "./train-list.ts";

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: { unseen: { type: "boolean", default: false } },
});
const [prep, ...runs] = positionals;
const tasks: Task[] = JSON.parse(await readFile(join(prep, "tasks.json"), "utf8"));
const host = (t: Task) => new URL(t.seed_url.replace(/%%(?:YYYY|MM|DD)/g, "0")).hostname;
const devFamilies = new Set(tasks.filter((t) => t.split === "dev").map((t) => familyOf(host(t))));
const unseen = new Set(
  tasks.filter((t) => t.split === "test" && !devFamilies.has(familyOf(host(t)))).map((t) => t.code),
);
const table: Record<string, Record<string, unknown>> = {};
for (const run of runs) {
  const [label, dir] = run.includes("=") ? run.split("=", 2) : [run, run];
  let rows = (await readFile(join(dir, "grades.jsonl"), "utf8"))
    .trim()
    .split("\n")
    .map((l) => JSON.parse(l));
  if (values.unseen) rows = rows.filter((r) => unseen.has(r.code));
  const s = summarize(rows);
  const pct = (a: number, b: number) => (b ? `${a}/${b} (${Math.round((100 * a) / b)}%)` : "-");
  table[label] = {
    サイト: s.sites,
    採点可能: s.evaluable,
    定義を生成: (s.statuses.done ?? 0) + (s.statuses.partial ?? 0),
    一覧一致: pct(s.listMatch, s.evaluable),
    ページ送り一致: pct(s.nextFound, s.nextGold),
    ページ送り誤検出: s.nextFalsePositive,
    題名一致: pct(s.titleMatch, s.articles),
    "本文Dice≥0.9": pct(s.bodyDiceAtLeast09, s.articles),
    本文Dice平均: s.bodyDiceMean?.toFixed(3),
    全項目一致: pct(s.allPass, s.evaluable),
    動的をplaywright判定: `${s.dynamicAsPlaywright}/${s.dynamicWithDefinition}`,
  };
}
console.log(values.unseen ? `開発用にない登録ドメインのテストサイト ${unseen.size} 件` : "全件");
console.table(table);
