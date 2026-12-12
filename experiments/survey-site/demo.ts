// 同じ保存ページに異なる定義を適用し、両方の site.json と checks.json を残す。
import { execFileSync } from "node:child_process";
import { cp, mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { loadChecks, RESULTS_DIR } from "./survey/results.ts";

const source = resolve(import.meta.dirname, "fixtures/news");
const site = JSON.parse(await readFile(resolve(source, "site.json"), "utf8"));
await mkdir(RESULTS_DIR, { recursive: true });
const run = await mkdtemp(resolve(RESULTS_DIR, "demo-"));
for (const [name, detail] of Object.entries({
  before: { title: ".headline", body: [".contents"] },
  after: site.detail,
})) {
  const dir = resolve(run, name, site.code);
  await cp(resolve(source, "work"), resolve(dir, "work"), { recursive: true });
  await writeFile(resolve(dir, "site.json"), JSON.stringify({ ...site, detail }, null, 2) + "\n");
  execFileSync(
    process.execPath,
    [resolve(import.meta.dirname, "survey/check-site.ts"), site.code],
    {
      env: { ...process.env, SURVEY_RESULTS_DIR: resolve(run, name) },
    },
  );
  const report = await loadChecks(resolve(dir, "checks.json"));
  const issues = report.findings.filter((f) => f.level !== "info").map((f) => f.check);
  console.log(name, report.verdict, issues, dir);
}
