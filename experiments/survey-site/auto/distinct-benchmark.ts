// 同一ホストの実ページの組を使い、固有行に対する加点の有無だけを切り替える。
import { readFileSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { gunzipSync } from "node:zlib";
import { JSDOM, VirtualConsole } from "jsdom";
import { RESULTS_DIR } from "../survey/results.ts";
import { getMenu, evaluateList } from "./menu-data.ts";
import { probeList } from "./list-probe.ts";

const dir = process.argv[2];
if (!dir) throw Error("npm run survey:distinct -- <article-extraction-benchmark の場所>");
const data: Record<string, { url: string }> = JSON.parse(
  readFileSync(resolve(dir, "ground-truth.json"), "utf8"),
);
const hosts = new Map<string, string[]>();
for (const id of Object.keys(data).sort()) {
  if (!/^[a-f0-9]{64}$/.test(id)) throw Error("invalid id");
  const host = new URL(data[id].url).hostname;
  const ids = hosts.get(host) ?? [];
  ids.push(id);
  hosts.set(host, ids);
}
function load(id: string) {
  return new JSDOM(
    gunzipSync(readFileSync(resolve(dir, "html", id + ".html.gz"))).toString("utf8"),
    { url: data[id].url, virtualConsole: new VirtualConsole() },
  ).window.document;
}

const date = "2026-12-01";
const labels = ["公募", "お知らせ", "記者発表", "新着情報", "会議資料", "採用案内"];
const scenarios = [
  { name: "short", overlap: 0 },
  { name: "shared2", overlap: 2 },
  { name: "shared3", overlap: 3 },
  { name: "shared4", overlap: 4 },
  { name: "shared6", overlap: 6 },
  { name: "mixed", overlap: 0 },
  { name: "menuOnly", overlap: 0 },
  { name: "competing", overlap: 0 },
  { name: "fullPageOnly", overlap: 0 },
  { name: "fullPage", overlap: 0 },
  { name: "fullPageShared2", overlap: 2 },
];
type Menu = NonNullable<ReturnType<typeof getMenu>>;

function block(doc: Document, id: string, links: { url: string; label: string }[]) {
  const ul = doc.createElement("ul");
  ul.id = id;
  for (const { url, label } of links) {
    const li = doc.createElement("li");
    const a = doc.createElement("a");
    a.textContent = label;
    a.href = url;
    li.append(a);
    ul.append(li);
  }
  doc.body.append(ul);
  return ul;
}
function trial(
  source: Document,
  reference: Document,
  menu: Menu,
  { name, overlap }: (typeof scenarios)[number],
) {
  // 本来の記事以外の候補も残す条件では、一覧のみを元のページの末尾に足す。
  const full = name.startsWith("fullPage");
  const page = full
    ? source
    : new JSDOM("<!DOCTYPE html><body></body>", { url: source.URL }).window.document;
  if (!full)
    block(
      page,
      "block-a",
      menu.urls.map((url, i) => ({ url, label: menu.labels[i] })),
    );
  const origin = new URL(page.URL).origin;
  const articles = labels.map((label, i) => ({
    url: origin + "/example-news/" + (20000 + i),
    label:
      name === "mixed" && i >= 2
        ? [
            "図書館の開館時間を延長します",
            "駅前広場の通行ルートが変わります",
            "市民農園の来年度の利用者を募集します",
            "廃食油の回収場所を追加しました",
          ][i - 2]
        : label,
  }));
  const extra =
    name === "competing"
      ? block(
          page,
          "block-c",
          labels.map((label, i) => ({ url: origin + "/example-news/" + (30000 + i), label })),
        )
      : undefined;
  const list =
    name === "menuOnly" || name === "fullPageOnly" ? undefined : block(page, "block-b", articles);
  const gold = new Set(list ? articles.map((a) => a.url) : []);
  const repost = overlap ? block(reference, "copies", articles.slice(0, overlap)) : undefined;

  try {
    const before = probeList(page, date, "context", reference);
    const residual = probeList(page, date, "residual", reference);
    const after = probeList(page, date, "distinct", reference);
    return {
      name,
      before: evaluateList(page, date, gold, before),
      residual: evaluateList(page, date, gold, residual),
      after: evaluateList(page, date, gold, after),
      first: after.candidates[0],
    };
  } finally {
    list?.remove();
    extra?.remove();
    repost?.remove();
    if (!full) page.defaultView?.close();
  }
}

const runs: { host: string; id: string; reference: string; trials: ReturnType<typeof trial>[] }[] =
  [];
for (const [host, ids] of hosts) {
  if (ids.length !== 2 || new URL(data[ids[0]].url).origin !== new URL(data[ids[1]].url).origin)
    continue;
  const pages = ids.map(load);
  try {
    const menus = pages.map(getMenu);
    if (!menus[0] || !menus[1]) continue;
    for (const i of [0, 1]) {
      runs.push({
        host,
        id: ids[i],
        reference: ids[1 - i],
        trials: scenarios.map((s) => trial(pages[i], pages[1 - i], menus[i], s)),
      });
    }
  } finally {
    pages.forEach((p) => p.defaultView?.close());
  }
}
if (!runs.length) throw Error("対象ペアがありません");
const summary = scenarios.map(({ name }, i) => {
  function counts(mode: "before" | "residual" | "after") {
    const results = runs.map((r) => r.trials[i][mode].outcome);
    return {
      exact: results.filter((o) => o === "exact").length,
      wrong: results.filter((o) => o === "wrong").length,
      hold: results.filter((o) => o === "hold").length,
    };
  }
  const b = counts("before"),
    r = counts("residual"),
    a = counts("after");
  return {
    name,
    n: runs.length,
    oldExact: b.exact,
    oldWrong: b.wrong,
    oldHold: b.hold,
    diffExact: r.exact,
    diffWrong: r.wrong,
    diffHold: r.hold,
    ...a,
  };
});
console.table(summary);
mkdirSync(RESULTS_DIR, { recursive: true });
const path = resolve(mkdtempSync(resolve(RESULTS_DIR, "distinct-")), "scores.json");
writeFileSync(path, JSON.stringify({ summary, runs }, null, 2) + "\n");
console.log(path);
