// 一覧候補の特徴量と、回答の一覧との一致度（Jaccard）を1サイト1行の JSONL にする。学習・分析用。
// 使い方: node bench/list-data.ts 準備ディレクトリ スナップショット 出力.jsonl [--split dev]
import { existsSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { documentOf } from "../auto/dom.ts";
import { listCandidates, type Reference } from "../auto/list-rank.ts";
import { referenceUrls } from "../auto/reference.ts";
import { urlKey } from "../shared/url-key.ts";
import { openPages } from "../src/pages.ts";
import { goldListUrls } from "./gold.ts";
import { jaccard } from "./grade.ts";
import type { Task } from "./prepare.ts";

export async function loadSeed(snapDir: string) {
  const fetch = JSON.parse(await readFile(join(snapDir, "fetch.json"), "utf8"));
  const pages = await openPages(join(snapDir, "work"), false);
  const seed = await pages.get(fetch.seedUrl).catch(() => undefined);
  if (!seed || seed.status !== 200 || !seed.text) return;
  const page = documentOf({ url: seed.url, html: seed.text });
  const references: Reference[] = [];
  for (const ref of referenceUrls(page)) {
    const saved = await pages.get(ref.url).catch(() => undefined);
    if (!saved || saved.status !== 200 || !saved.text || saved.pdf) continue;
    const doc = documentOf({ url: saved.url, html: saved.text });
    if (new URL(doc.URL).origin !== new URL(page.URL).origin || urlKey(doc.URL) === urlKey(page.URL))
      continue;
    references.push({ doc, kind: ref.kind });
  }
  return { page, references, crawlDate: pages.crawlDate, pages };
}

if (import.meta.main) {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: { split: { type: "string", default: "dev" } },
  });
  const [prep, snap, output] = positionals;
  const tasks: Task[] = JSON.parse(await readFile(join(prep, "tasks.json"), "utf8"));
  const lines: string[] = [];
  for (const task of tasks.filter((t) => t.split === values.split)) {
    const dir = join(snap, task.code);
    if (!existsSync(join(dir, "fetch.json"))) continue;
    const loaded = await loadSeed(dir);
    if (!loaded) continue;
    const gold = JSON.parse(await readFile(join(prep, "gold", task.path, "result.json"), "utf8"));
    const goldUrls = goldListUrls(loaded.page, gold);
    if (!goldUrls.length) continue;
    const candidates = listCandidates(loaded.page, loaded.crawlDate, loaded.references);
    lines.push(
      JSON.stringify({
        code: task.code,
        rendering: task.rendering,
        gold: goldUrls.length,
        references: loaded.references.map((r) => r.kind),
        candidates: candidates.map((c) => ({
          list: c.list,
          kind: c.kind,
          n: c.urls.length,
          jaccard: jaccard(goldUrls, c.urls) ?? 0,
          x: c.x,
        })),
      }),
    );
    for (const d of [loaded.page, ...loaded.references.map((r) => r.doc)]) d.defaultView?.close();
  }
  await writeFile(output, lines.join("\n") + "\n");
  console.log(JSON.stringify({ sites: lines.length, output }));
}
