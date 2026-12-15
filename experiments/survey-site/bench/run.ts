// 保存ページだけでブランクを埋め、回答と比べる。通信しない。
// 使い方: node bench/run.ts 準備ディレクトリ スナップショット 出力先 [--list-mode learned|diff|plain]
//          [--weights 重み.json] [--threshold 0.5]
//          [--split dev|test] [--rendering static|dynamic] [--only S-001,...]
// 出力: 出力先/<code>/{site.json,result.json,fill.json}、grades.jsonl、summary.json
import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { toResultJson } from "../auto/convert.ts";
import { fillSite, type ListMode } from "../auto/fill.ts";
import { openPages } from "../src/pages.ts";
import { gradeSite, summarize } from "./grade.ts";
import type { Task } from "./prepare.ts";

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: {
    "list-mode": { type: "string", default: "learned" },
    weights: { type: "string" },
    threshold: { type: "string" },
    split: { type: "string" },
    rendering: { type: "string" },
    only: { type: "string" },
    quiet: { type: "boolean", default: false },
  },
});
const [prep, snap, output] = positionals;
if (!prep || !snap || !output) throw Error("node bench/run.ts 準備ディレクトリ スナップショット 出力先");
if (existsSync(output)) throw Error("出力先は新規ディレクトリを指定してください: " + output);
let tasks: Task[] = JSON.parse(await readFile(join(prep, "tasks.json"), "utf8"));
if (values.split) tasks = tasks.filter((t) => t.split === values.split);
if (values.rendering) tasks = tasks.filter((t) => t.rendering === values.rendering);
if (values.only) {
  const only = new Set(values.only.split(","));
  tasks = tasks.filter((t) => only.has(t.code));
}
tasks = tasks.filter((t) => existsSync(join(snap, t.code, "fetch.json")));
await mkdir(output, { recursive: true });
const weights = values.weights ? JSON.parse(await readFile(values.weights, "utf8")) : undefined;
const rows = [];
for (const task of tasks) {
  const dir = join(snap, task.code);
  const blank = JSON.parse(await readFile(join(prep, "blank", task.path, "result.json"), "utf8"));
  const gold = JSON.parse(await readFile(join(prep, "gold", task.path, "result.json"), "utf8"));
  const pages = await openPages(join(dir, "work"), false);
  let staticSeedHtml: string | undefined;
  if (task.rendering === "dynamic" && existsSync(join(dir, "work-static", "pages.json"))) {
    const staticPages = await openPages(join(dir, "work-static"), false);
    const fetch = JSON.parse(await readFile(join(dir, "fetch.json"), "utf8"));
    staticSeedHtml = await staticPages.get(fetch.seedUrl).then(
      (p) => p.text,
      () => undefined,
    );
  }
  let result;
  try {
    result = await fillSite({
      code: "G1-001",
      seed: blank.meta.seed_url,
      name: blank.meta.site_name,
      pages,
      staticSeedHtml,
      options: {
        listMode: values["list-mode"] as ListMode,
        ...(weights && { weights }),
        ...(values.threshold !== undefined && { threshold: Number(values.threshold) }),
      },
    });
  } catch (error) {
    result = { status: "error", reason: String(error).slice(0, 300) } as const;
  }
  const out = join(output, task.code);
  await mkdir(out, { recursive: true });
  await writeFile(join(out, "fill.json"), JSON.stringify(result, null, 1) + "\n");
  let generated = null;
  if ("site" in result && result.site) {
    generated = toResultJson(result.site, blank);
    await writeFile(join(out, "site.json"), JSON.stringify(result.site, null, 2) + "\n");
    await writeFile(join(out, "result.json"), JSON.stringify(generated, null, 2) + "\n");
  }
  const grade = await gradeSite(gold, generated as never, dir);
  const status = result.status === "aborted" ? "aborted:" + result.category : result.status;
  const row = {
    code: task.code,
    split: task.split,
    rendering: task.rendering,
    status,
    browser: "site" in result ? result.site?.browser : undefined,
    grade,
  };
  rows.push(row);
  if (!values.quiet)
    console.log(
      JSON.stringify({
        code: task.code,
        status,
        list: grade.evaluable ? grade.list.jaccard.toFixed(2) : grade.reason,
      }),
    );
}
await writeFile(join(output, "grades.jsonl"), rows.map((r) => JSON.stringify(r)).join("\n") + "\n");
const summary = {
  listMode: values["list-mode"],
  split: values.split ?? "all",
  threshold: values.threshold ?? null,
  ...summarize(rows),
};
await writeFile(join(output, "summary.json"), JSON.stringify(summary, null, 1) + "\n");
console.log(JSON.stringify(summary, null, 1));
console.error("出力: " + resolve(output));
