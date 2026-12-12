// 定義も採点データも要らない。1一覧1行の JSONL を標準出力に書く。
import { open, readFile } from "node:fs/promises";
import { parseArgs } from "node:util";
import { openPages, expandSeedUrl } from "../../src/pages.ts";
import { documentOf } from "../dom.ts";
import { listReport } from "./list-report.ts";
import { csvHeader, csvReport } from "./diff-csv.ts";

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: { csv: { type: "string" } },
});
const [work, file] = positionals;
if (positionals.length !== 2)
  throw Error("npm run --silent survey:diff -- WORK seeds.json [--csv FILE]");
const seeds: unknown = JSON.parse(await readFile(file, "utf8"));
if (
  !Array.isArray(seeds) ||
  !seeds.length ||
  !seeds.every((s) => typeof s === "string" && s.trim())
)
  throw Error("一覧URLの配列を指定してください");
const pages = await openPages(work, false);
async function compare(seed: string) {
  const saved = await pages.get(expandSeedUrl(seed, pages.crawlDate));
  if (saved.status !== 200 || !saved.text || saved.pdf) throw Error("保存HTMLが必要です");
  const page = documentOf({ url: saved.url, html: saved.text });
  try {
    return await listReport(page, pages);
  } finally {
    page.defaultView?.close();
  }
}
const csv = values.csv ? await open(values.csv, "wx") : undefined;
try {
  await csv?.writeFile(csvHeader);
  for (const seed of seeds) {
    const result = await compare(seed).catch((error: unknown) => {
      process.exitCode = 1;
      return { error: error instanceof Error ? error.message : String(error) };
    });
    console.log(JSON.stringify({ seed, ...result }));
    await csv?.writeFile(csvReport(seed, result));
  }
} finally {
  await csv?.close();
}
