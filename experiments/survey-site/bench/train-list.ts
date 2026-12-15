// 一覧候補の順位付けを学習する（ページ内の候補から1つを選ぶ conditional logit）。
// 使い方: node bench/train-list.ts 学習.jsonl hosts.json [--out auto/list-weights.json] [--folds 5] [--l2 0.02] [--threshold 0.2] [--confident 0.7]
// 交差検証は登録ドメイン単位で分け、同じ CMS の別ホストが学習と検証にまたがらないようにする。
import { readFile, writeFile } from "node:fs/promises";
import { parseArgs } from "node:util";
import type { Weights } from "../auto/list-rank.ts";

type Cand = { x: Record<string, number>; jaccard: number; n: number };
type Site = { code: string; family: string; candidates: Cand[] };

export function familyOf(host: string) {
  const parts = host.toLowerCase().split(".");
  const n = /^(?:co|go|or|ne|ac|ed|gr|lg)\.jp$/.test(parts.slice(-2).join(".")) ? 3 : 2;
  return parts.slice(-n).join(".");
}

// 同じ登録ドメイン（同じ CMS の別ホスト）が多いと重みがその型に寄るので、ドメインごとの重みを均等にする。
export function train(
  sites: Site[],
  keys: string[],
  { l2 = 0.02, iterations = 600, balance = true } = {},
) {
  const familySize = new Map<string, number>();
  for (const s of sites) familySize.set(s.family, (familySize.get(s.family) ?? 0) + 1);
  const all = sites.flatMap((s) => s.candidates);
  const mean = keys.map((k) => all.reduce((s, c) => s + (c.x[k] ?? 0), 0) / (all.length || 1));
  const std = keys.map((k, i) => {
    const v = all.reduce((s, c) => s + ((c.x[k] ?? 0) - mean[i]) ** 2, 0) / (all.length || 1);
    return Math.sqrt(v) || 1;
  });
  const data = sites
    .map((s) => ({
      xs: s.candidates.map((c) => keys.map((k, i) => ((c.x[k] ?? 0) - mean[i]) / std[i])),
      pos: s.candidates.map((c) => c.jaccard >= 0.8),
      weight: balance ? 1 / familySize.get(s.family)! : 1,
    }))
    .filter((s) => s.pos.some(Boolean));
  const totalWeight = data.reduce((a, d) => a + d.weight, 0);
  const w = keys.map(() => 0);
  const m = keys.map(() => 0);
  const v = keys.map(() => 0);
  const [b1, b2, lr] = [0.9, 0.999, 0.05];
  for (let t = 1; t <= iterations; t++) {
    const grad = w.map((wi) => 2 * l2 * wi);
    for (const { xs, pos, weight } of data) {
      const logits = xs.map((x) => x.reduce((s, xi, i) => s + xi * w[i], 0));
      const top = Math.max(...logits);
      const e = logits.map((l) => Math.exp(l - top));
      const z = e.reduce((a, b) => a + b, 0);
      const zp = e.reduce((a, b, i) => a + (pos[i] ? b : 0), 0);
      xs.forEach((x, c) => {
        const d = e[c] / z - (pos[c] ? e[c] / zp : 0);
        if (d) x.forEach((xi, i) => (grad[i] += (weight * d * xi) / totalWeight));
      });
    }
    for (let i = 0; i < w.length; i++) {
      m[i] = b1 * m[i] + (1 - b1) * grad[i];
      v[i] = b2 * v[i] + (1 - b2) * grad[i] ** 2;
      w[i] -= (lr * (m[i] / (1 - b1 ** t))) / (Math.sqrt(v[i] / (1 - b2 ** t)) + 1e-8);
    }
  }
  return { keys, mean, std, w } satisfies Weights;
}

export function choose(site: Site, weights: Weights) {
  const logits = site.candidates.map((c) =>
    weights.keys.reduce(
      (s, k, i) => s + weights.w[i] * (((c.x[k] ?? 0) - weights.mean[i]) / weights.std[i]),
      0,
    ),
  );
  if (!logits.length) return undefined;
  const top = Math.max(...logits);
  const e = logits.map((l) => Math.exp(l - top));
  const z = e.reduce((a, b) => a + b, 0);
  const best = logits.indexOf(top);
  return { candidate: site.candidates[best], probability: e[best] / z };
}

if (import.meta.main) {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: {
      out: { type: "string" },
      folds: { type: "string", default: "5" },
      l2: { type: "string", default: "0.02" },
      "no-balance": { type: "boolean", default: false },
      drop: { type: "string", default: "" },
      // 保存する重みに添える採用しきい値（未満は一覧を空にする）と、要確認にする確率。
      threshold: { type: "string", default: "0.2" },
      confident: { type: "string", default: "0.7" },
    },
  });
  const rows = (await readFile(positionals[0], "utf8")).trim().split("\n").map((l) => JSON.parse(l));
  const hosts: Record<string, string> = JSON.parse(await readFile(positionals[1], "utf8"));
  const sites: Site[] = rows.map((r) => ({
    code: r.code,
    family: familyOf(hosts[r.code] ?? r.code),
    candidates: r.candidates,
  }));
  const drop = new Set(values.drop.split(",").filter(Boolean));
  const keys = [...new Set(sites.flatMap((s) => s.candidates.flatMap((c) => Object.keys(c.x))))]
    .filter((k) => !drop.has(k))
    .sort();
  const families = [...new Set(sites.map((s) => s.family))].sort();
  const folds = Number(values.folds);
  const l2 = Number(values.l2);
  const results: { site: Site; probability: number; match: boolean; oracle: boolean; rule: boolean }[] = [];
  for (let f = 0; f < folds; f++) {
    const held = new Set(families.filter((_, i) => i % folds === f));
    const weights = train(sites.filter((s) => !held.has(s.family)), keys, {
      l2,
      balance: !values["no-balance"],
    });
    for (const site of sites.filter((s) => held.has(s.family))) {
      const pick = choose(site, weights);
      const ruleTop = [...site.candidates].sort((a, b) => b.x.rule - a.x.rule)[0];
      results.push({
        site,
        probability: pick?.probability ?? 0,
        match: (pick?.candidate.jaccard ?? 0) >= 0.8,
        oracle: site.candidates.some((c) => c.jaccard >= 0.8),
        rule: (ruleTop?.jaccard ?? 0) >= 0.8,
      });
    }
  }
  // ドメインごとに均等に数えた正解率（同じ型のサイトが多いドメインで水増ししない）。
  const byFamily = new Map<string, typeof results>();
  for (const r of results) byFamily.set(r.site.family, [...(byFamily.get(r.site.family) ?? []), r]);
  const macro = (f: (r: (typeof results)[number]) => boolean) =>
    +(
      [...byFamily.values()].reduce((a, rs) => a + rs.filter(f).length / rs.length, 0) /
      byFamily.size
    ).toFixed(3);
  const curve = [0, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8].map((t) => {
    const kept = results.filter((r) => r.probability >= t);
    return {
      threshold: t,
      filled: kept.length,
      correct: kept.filter((r) => r.match).length,
      precision: kept.length ? +(kept.filter((r) => r.match).length / kept.length).toFixed(3) : null,
    };
  });
  console.log(
    JSON.stringify(
      {
        sites: results.length,
        oracle: results.filter((r) => r.oracle).length,
        ruleTop1: results.filter((r) => r.rule).length,
        learnedTop1: results.filter((r) => r.match).length,
        families: byFamily.size,
        familyMacro: { oracle: macro((r) => r.oracle), rule: macro((r) => r.rule), learned: macro((r) => r.match) },
        curve,
        misses: results.filter((r) => r.oracle && !r.match).map((r) => r.site.code),
      },
      null,
      1,
    ),
  );
  if (values.out) {
    const weights = train(sites, keys, { l2, balance: !values["no-balance"] });
    const saved = {
      ...weights,
      threshold: Number(values.threshold),
      confident: Number(values.confident),
      trainedOn: { sites: sites.length, families: families.length, l2, balance: !values["no-balance"] },
    };
    await writeFile(values.out, JSON.stringify(saved, null, 1) + "\n");
    const ranked = weights.keys
      .map((k, i) => [k, +weights.w[i].toFixed(3)] as const)
      .sort((a, b) => Math.abs(b[1]) - Math.abs(a[1]));
    console.log(JSON.stringify(ranked.slice(0, 15)));
  }
}
