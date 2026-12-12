// 保存ページだけから一覧と比較相手の両方を決める。ファイル名・保存順は使わない。
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { urlKey } from "../shared/url-key.ts";
import { resolveHttpUrl } from "../src/items.ts";
import { openPages } from "../src/pages.ts";
import { RESULTS_DIR } from "../survey/results.ts";
import { documentOf } from "./dom.ts";
import { generate } from "./generator.ts";
import { probeList } from "./list-probe.ts";

export async function htmlUrls(work: string) {
  const { pages } = JSON.parse(await readFile(resolve(work, "pages.json"), "utf8"));
  return Object.keys(pages)
    .filter((url) => {
      const { file, status, pdf } = pages[url];
      return status === 200 && !pdf && file?.endsWith(".html");
    })
    .sort();
}

function links(page: Document) {
  const keys = new Set<string>();
  for (const a of page.querySelectorAll("a[href]")) {
    const url = resolveHttpUrl(a.getAttribute("href"), page.baseURI);
    if (url) keys.add(urlKey(url));
  }
  return keys;
}

export async function findSeed(work: string) {
  const pages = await openPages(work, false);
  const inputs = [];
  try {
    for (const url of await htmlUrls(work)) {
      const saved = await pages.get(url);
      const page = documentOf({ url: saved.url, html: saved.text });
      inputs.push({ url, page, keys: links(page) });
    }
    const candidates = [];
    for (const input of inputs) {
      // 共通リンクが最も多い別ページを優先する。同点なら URL 順。
      const other = inputs
        .filter(
          (p) =>
            p.page.location.origin === input.page.location.origin &&
            urlKey(p.page.URL) !== urlKey(input.page.URL),
        )
        .map((p) => ({ ...p, shared: [...input.keys].filter((key) => p.keys.has(key)).length }))
        .sort((a, b) => b.shared - a.shared)[0];
      if (!other) continue;
      const { list, candidates: groups } = probeList(
        input.page,
        pages.crawlDate,
        "distinct",
        other.page,
      );
      if (list) candidates.push({ seed: input.url, reference: other.url, score: groups[0].score });
    }
    candidates.sort((a, b) => b.score - a.score);
    const [first, second] = candidates;
    if (!first) throw Error("同じサイトの保存 HTML から一覧を特定できません");
    if (second && first.score - second.score < 0.8) throw Error("一覧ページの候補が拮抗");
    return first;
  } finally {
    for (const { page } of inputs) page.defaultView?.close();
  }
}

export async function rebuild(work: string, output: string, code = "G1-001") {
  const { seed, reference } = await findSeed(work);
  return generate({ code, seed, reference, work, output });
}

if (import.meta.main) {
  const [work, code] = process.argv.slice(2);
  if (!work) throw Error("npm run survey:rebuild -- workディレクトリ [サイトコード]");
  const { dir, site, verdict, review, listComparison } = await rebuild(
    resolve(work),
    RESULTS_DIR,
    code,
  );
  console.log(JSON.stringify({ dir, site, verdict, review, listComparison }, null, 2));
}
