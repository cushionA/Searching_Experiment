// ブランクの result.json（seed とサイト名だけ）を LLM なしで埋める。
// 使い方: npm run survey:fill -- ブランク(ファイルかディレクトリ) 出力先 [--work-root DIR] [--live] [--render]
//         [--threshold 0.5] [--list-mode learned|diff|plain]
// 既定は保存済みページだけを使う（通信しない）。--live で未保存の seed・比較ページ・記事を1サイト10回まで取得、
// --render で静的 HTML から一覧を読めないサイトを Chromium で描画して読み直す（描画も10回まで）。
// 出力: 出力先/<original_no>/<kanri_code>/{result.json,site.json,fill.json} と 出力先/fill-summary.csv。
// 既存の result.json は上書きしない。
import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, stat, writeFile } from "node:fs/promises";
import { basename, dirname, join, relative, resolve } from "node:path";
import { parseArgs } from "node:util";
import { openPages, type Pages } from "../src/pages.ts";
import { launchBrowser, openRenderedPages, type Browser } from "../src/render.ts";
import { toResultJson } from "./convert.ts";
import { fillSite, toToolSeed, type FillResult, type ListMode } from "./fill.ts";
import { expandSeedUrl } from "../src/pages.ts";

async function blanks(input: string): Promise<string[]> {
  if ((await stat(input)).isFile()) return [input];
  const found: string[] = [];
  for (const entry of await readdir(input, { withFileTypes: true })) {
    const path = join(input, entry.name);
    if (entry.isDirectory()) found.push(...(await blanks(path)));
    else if (entry.name === "result.json") found.push(path);
  }
  return found.sort();
}

const csv = (v: unknown) => {
  const s = String(v ?? "");
  return /[",\n]/.test(s) ? '"' + s.replaceAll('"', '""') + '"' : s;
};

try {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: {
      "work-root": { type: "string" },
      live: { type: "boolean", default: false },
      render: { type: "boolean", default: false },
      threshold: { type: "string" },
      "list-mode": { type: "string", default: "learned" },
    },
  });
  const [input, output] = positionals;
  if (!input || !output)
    throw Error("npm run survey:fill -- ブランク 出力先 [--work-root DIR] [--live] [--render]");
  const files = await blanks(input);
  const root = (await stat(input)).isFile() ? dirname(dirname(dirname(input))) : input;
  const workRoot = values["work-root"] ?? output;
  let browser: Browser | undefined;
  const summary = ["path,status,category,probability,browser,samples,reason"];
  for (const file of files) {
    const rel = relative(root, dirname(file)) || basename(dirname(file));
    const out = join(output, rel);
    if (existsSync(join(out, "result.json"))) {
      summary.push([rel, "skipped", "", "", "", "", "出力済み"].map(csv).join(","));
      continue;
    }
    const blank = JSON.parse(await readFile(file, "utf8"));
    const seed: string = blank.meta?.seed_url;
    if (!seed) throw Error("seed_url がありません: " + file);
    const work = join(workRoot, rel, "work");
    const pages = await openPages(work, values.live, 10);
    const options = {
      listMode: values["list-mode"] as ListMode,
      ...(values.threshold !== undefined && { threshold: Number(values.threshold) }),
    };
    const run = (p: Pages, staticSeedHtml?: string) =>
      fillSite({ code: "G1-001", seed, name: blank.meta.site_name, pages: p, staticSeedHtml, options });
    let result: FillResult = await run(pages);
    const unreadable =
      result.status === "aborted"
        ? ["NEEDS_BROWSER", "SELECTOR_NOT_FOUND"].includes(result.category)
        : result.status === "partial" && !result.samples.length;
    if (values.render && unreadable) {
      browser ??= await launchBrowser();
      const rendered = await openRenderedPages(join(workRoot, rel, "work-rendered"), browser, 10);
      const seedUrl = expandSeedUrl(toToolSeed(seed), pages.crawlDate);
      const staticSeedHtml = await pages.get(seedUrl).then(
        (p) => p.text,
        () => undefined,
      );
      const second = await run(rendered, staticSeedHtml);
      if (second.status !== "aborted") result = second;
    }
    await mkdir(out, { recursive: true });
    await writeFile(join(out, "fill.json"), JSON.stringify(result, null, 1) + "\n");
    if (result.status !== "aborted") {
      await writeFile(join(out, "site.json"), JSON.stringify(result.site, null, 2) + "\n");
      const filled = toResultJson(result.site, blank);
      (filled.meta as Record<string, unknown>).fill = {
        status: result.status,
        probability: result.list.probability ?? null,
        review: result.review,
      };
      await writeFile(join(out, "result.json"), JSON.stringify(filled, null, 2) + "\n");
    }
    summary.push(
      [
        rel,
        result.status,
        result.status === "aborted" ? result.category : "",
        result.status === "aborted" ? "" : (result.list.probability ?? ""),
        result.status === "aborted" ? "" : result.site.browser,
        result.status === "aborted" ? "" : result.samples.length,
        result.status === "aborted" ? result.reason : result.review.join(" / "),
      ]
        .map(csv)
        .join(","),
    );
    console.error(summary.at(-1));
  }
  await browser?.close();
  await mkdir(output, { recursive: true });
  await writeFile(join(output, "fill-summary.csv"), summary.join("\n") + "\n");
  console.log(JSON.stringify({ output: resolve(output), blanks: files.length }));
} catch (e) {
  console.error(JSON.stringify({ error: e instanceof Error ? e.message : String(e) }));
  process.exitCode = 1;
}
