// 回答データ（survey_results/<original_no>/<kanri_code>/result.json）から、定義を抜いたブランクと
// 正解を別々のディレクトリに作り、ホスト単位で dev / test に分ける。
// 使い方: node bench/prepare.ts 回答のsurvey_results 出力先 [--seed 1] [--static 200,100] [--dynamic 40,20]
// 出力先は新規ディレクトリ。blank/ は生成側の入力、gold/ は採点だけが読む。
import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { randomOf } from "./random.ts";

type Gold = {
  meta: Record<string, unknown> & { seed_url: string; rendering?: string; list_rendering?: string };
  list_page?: { article_url?: { selector?: string | null } };
  detail_page?: { content?: { body?: unknown[] } };
  intermediate_page?: { external?: unknown };
  local_mode?: unknown;
};
export type Task = {
  code: string;
  path: string; // <original_no>/<kanri_code>
  split: "dev" | "test";
  rendering: "static" | "dynamic";
  seed_url: string;
  site_name: string;
};

// 生成側に渡す項目。rendering・セレクタ・本文の見本は正解なので渡さない。
export function blankOf(gold: Gold) {
  const { original_no, media_code, site_name, domain, seed_url } = gold.meta;
  return {
    meta: { original_no, media_code, site_name, domain, seed_url, source: "blank" },
    list_page: { url: seed_url },
    detail_page: {},
    review_result: null,
  };
}

// 採点できる回答だけを使う。中間ページ経由とローカルモードは本番の取得経路が異なる。
export function eligibility(gold: Gold) {
  if (gold.meta.source === "reuse") return "reuse";
  if (!gold.list_page?.article_url?.selector) return "no_list_selector";
  if (!gold.detail_page?.content?.body?.length) return "no_body";
  if (gold.local_mode) return "local_mode";
  const external = gold.intermediate_page?.external;
  if (external && external !== false) return "intermediate_page";
  return "ok";
}

export function renderingOf(gold: Gold): "static" | "dynamic" {
  return gold.meta.rendering === "dynamic" || gold.meta.list_rendering === "dynamic"
    ? "dynamic"
    : "static";
}

const csv = (v: unknown) => {
  const s = String(v ?? "");
  return /[",\n]/.test(s) ? '"' + s.replaceAll('"', '""') + '"' : s;
};

if (import.meta.main) {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: {
      seed: { type: "string", default: "1" },
      static: { type: "string", default: "200,100" },
      dynamic: { type: "string", default: "40,20" },
    },
  });
  const [source, output] = positionals;
  if (!source || !output) throw Error("node bench/prepare.ts 回答のsurvey_results 出力先");
  if (existsSync(output)) throw Error("出力先は新規ディレクトリを指定してください: " + output);
  const quota = {
    static: values.static.split(",").map(Number) as [number, number],
    dynamic: values.dynamic.split(",").map(Number) as [number, number],
  };
  const manifest: string[] = ["path,origin,eligibility,rendering,host,seed_url"];
  const byHost = new Map<string, { path: string; gold: Gold }[]>();
  const counts: Record<string, number> = {};
  for (const no of (await readdir(source)).sort()) {
    const dir = join(source, no);
    if (!/^\d+$/.test(no)) continue;
    for (const kanri of (await readdir(dir)).sort()) {
      const file = join(dir, kanri, "result.json");
      if (!existsSync(file)) continue;
      const gold = JSON.parse(await readFile(file, "utf8")) as Gold;
      const path = no + "/" + kanri;
      const status = eligibility(gold);
      counts[status] = (counts[status] ?? 0) + 1;
      const origin = gold.meta.source === "reuse" ? "reuse" : "surveyed";
      manifest.push(
        [path, origin, status, renderingOf(gold), hostOf(gold.meta.seed_url), gold.meta.seed_url]
          .map(csv)
          .join(","),
      );
      // 流用分も含めて全件のブランクを作る。正解は実調査分（surveyed）だけ。
      await mkdir(join(output, "blank", path), { recursive: true });
      await writeFile(
        join(output, "blank", path, "result.json"),
        JSON.stringify(blankOf(gold), null, 2) + "\n",
      );
      if (origin === "reuse") continue;
      await mkdir(join(output, "gold", path), { recursive: true });
      await writeFile(join(output, "gold", path, "result.json"), JSON.stringify(gold, null, 2));
      if (status !== "ok") continue;
      const host = hostOf(gold.meta.seed_url);
      byHost.set(host, [...(byHost.get(host) ?? []), { path, gold }]);
    }
  }
  // ホストごとに1件を固定シードで選び、ホストの重複なく dev / test に振り分ける。
  const random = randomOf(Number(values.seed));
  const hosts = [...byHost.keys()].sort();
  for (let i = hosts.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [hosts[i], hosts[j]] = [hosts[j], hosts[i]];
  }
  const tasks: Task[] = [];
  const taken = { static: [0, 0], dynamic: [0, 0] };
  for (const host of hosts) {
    const rows = byHost.get(host)!;
    const { path, gold } = rows[Math.floor(random() * rows.length)];
    const rendering = renderingOf(gold);
    const [devQuota, testQuota] = quota[rendering];
    const t = taken[rendering];
    const split = t[0] < devQuota ? "dev" : t[1] < testQuota ? "test" : undefined;
    if (!split) continue;
    t[split === "dev" ? 0 : 1]++;
    tasks.push({
      code: (rendering === "static" ? "S" : "D") + "-" + String(tasks.length + 1).padStart(3, "0"),
      path,
      split,
      rendering,
      seed_url: gold.meta.seed_url,
      site_name: String(gold.meta.site_name ?? ""),
    });
  }
  await writeFile(join(output, "_manifest.csv"), manifest.join("\n") + "\n");
  await writeFile(join(output, "tasks.json"), JSON.stringify(tasks, null, 1) + "\n");
  console.log(
    JSON.stringify({ output: resolve(output), counts, eligibleHosts: byHost.size, taken }, null, 1),
  );
}

export function hostOf(url: string) {
  try {
    return new URL(url.replace(/%%(?:YYYY|MM|DD)/g, "0")).hostname;
  } catch {
    return url;
  }
}
