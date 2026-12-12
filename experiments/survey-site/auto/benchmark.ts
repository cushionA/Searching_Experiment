// scrapinghub/article-extraction-benchmark の保存 HTML のみ使用。正解本文は採点時だけ読む。
import { readFileSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { gunzipSync } from "node:zlib";
import { compact, discover, documentOf, grams, overlap, type Sample } from "./dom.ts";
import { learnDetail } from "./detail.ts";
import { RESULTS_DIR } from "../survey/results.ts";

const dir = process.argv[2];
if (!dir) throw Error("npm run survey:benchmark -- <article-extraction-benchmark の場所>");
mkdirSync(RESULTS_DIR, { recursive: true });
const run = mkdtempSync(resolve(RESULTS_DIR, "benchmark-"));
console.log(run);
type RecordRow = { url: string; articleBody?: string };
const data: Record<string, RecordRow> = JSON.parse(
  readFileSync(resolve(dir, "ground-truth.json"), "utf8"),
);
const groups = new Map<string, string[]>();
for (const id of Object.keys(data).sort()) {
  const host = new URL(data[id].url).hostname;
  const group = groups.get(host) ?? [];
  group.push(id);
  groups.set(host, group);
}
function input(id: string): Sample {
  if (!/^[a-f0-9]{64}$/.test(id)) throw Error("invalid id");
  return {
    url: data[id].url,
    html: gunzipSync(readFileSync(resolve(dir, "html", id + ".html.gz"))).toString("utf8"),
  };
}

// 既存の extractArticle と同じ順序で本文だけを測る。タイトルの有無は本文評価に含めない。
function apply(sample: Sample, selector?: string, exclude: string[] = []) {
  if (!selector) return "";
  const page = documentOf(sample);
  try {
    for (const css of ["script", "style", "noscript", ...exclude])
      page.querySelectorAll(css).forEach((n) => n.remove());
    return compact([...page.querySelectorAll(selector)].map((n) => n.textContent).join(""));
  } catch {
    return "";
  } finally {
    page.defaultView?.close();
  }
}
const strategies = ["rawCss", "generated", "adaptive", "defuddle"] as const;
const results: {
  host: string;
  id: string;
  method: string;
  selector: string;
  error: string;
  scores: Record<string, { precision: number; recall: number; f1: number; chars: number }>;
}[] = [];
for (const [host, ids] of groups) {
  if (ids.length !== 2) continue;
  const samples = ids.map(input);
  const refs = samples.map((sample) => discover(sample));
  for (const i of [0, 1]) {
    const target = samples[1 - i];
    const output = {
      rawCss: apply(target, refs[i].selector),
      generated: "",
      adaptive: "",
      defuddle: refs[1 - i].text,
    };
    let method = "unavailable",
      selector = "",
      error = "";
    try {
      const { template } = learnDetail([samples[i]], undefined, [refs[i]]);
      selector = template.detail.body![0];
      output.generated = apply(target, selector, template.detail.exclude);
      const next = learnDetail([target], template);
      method = next.method;
      output.adaptive = apply(target, next.template.detail.body![0], next.template.detail.exclude);
    } catch (e) {
      error = String(e);
    }
    const id = ids[1 - i];
    const gold = grams(compact(data[id].articleBody ?? ""));
    const scores = Object.fromEntries(
      strategies.map((key) => [
        key,
        {
          ...overlap(grams(output[key]), gold),
          chars: output[key].length,
        },
      ]),
    );
    results.push({ host, id, method, selector, error, scores });
  }
  console.log(results.length, host);
}
const summary = strategies.map((key) => {
  const rows = results.map((r) => r.scores[key]);
  const mean = (metric: "precision" | "recall" | "f1") =>
    rows.reduce((n, r) => n + r[metric], 0) / rows.length;
  return {
    key,
    n: rows.length,
    extracted: rows.filter((r) => r.chars > 0).length,
    precision: mean("precision"),
    recall: mean("recall"),
    f1: mean("f1"),
    above90: rows.filter((r) => r.f1 >= 0.9).length,
  };
});
console.table(summary);
const methods = Object.fromEntries(
  [...new Set(results.map((r) => r.method))].map((m) => [
    m,
    results.filter((r) => r.method === m).length,
  ]),
);
console.log(methods);
const changes = Object.keys(methods).map((method) => {
  const group = results.filter((r) => r.method === method);
  const diff = group.map((r) => r.scores.adaptive.f1 - r.scores.generated.f1);
  return {
    method,
    n: group.length,
    better: diff.filter((d) => d > 1e-6).length,
    worse: diff.filter((d) => d < -1e-6).length,
    meanChange: diff.reduce((a, b) => a + b, 0) / group.length,
  };
});
console.table(changes);
writeFileSync(
  resolve(run, "scores.json"),
  JSON.stringify({ summary, methods, changes, results }, null, 2) + "\n",
);
