import type { CrawlSite } from "../shared/crawl-site.ts";
import {
  compact,
  containers,
  discover,
  documentOf,
  features,
  grams,
  noise,
  overlap,
  selectors,
  similarity,
  summarize,
  textOf,
  unique,
  type Fingerprint,
  type Sample,
  type Hint,
} from "./dom.ts";

export class DetailInferenceError extends Error {}

export const LOW_AGREEMENT = "本文候補の一致度が低い";
type Detail = CrawlSite["detail"];
export type Template = {
  origin: string;
  detail: Detail;
  fingerprint: Fingerprint;
  sampleCount: number;
};
type Input = { sample: Sample; page: Document; hint?: Hint };
type Candidate = { node: Element; fp: Fingerprint; score: number; text: string; agreement: number };
const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;

// 複数ページで同じ見出しを指すセレクタを探す。サイト名の h1 だけを拾わない。
function titleFor(rows: Input[]) {
  const pool = new Set<string>();
  for (const el of rows[0].page.querySelectorAll(
    'h1,h2,h3,[itemprop="headline"],.title,.headline',
  )) {
    if (!el.closest(noise) && textOf(el)) selectors(el).forEach((s) => pool.add(s));
  }
  let best = "",
    high = -Infinity;
  for (const selector of pool) {
    const heads = rows.map(({ page }) => unique(page, selector));
    if (heads.some((h) => !h || !textOf(h) || textOf(h).length > 500)) continue;
    const texts = heads.map((h) => textOf(h!));
    if (rows.length > 1 && new Set(texts).size === 1) continue;
    const score =
      mean(
        rows.map(({ sample, page, hint }, i) => {
          const refs = [
            sample.listTitle,
            page.querySelector('meta[property="og:title"]')?.getAttribute("content"),
            hint?.title,
            page.title,
          ]
            .filter(Boolean)
            .map((v) => compact(v!));
          return (
            (heads[i]?.localName === "h1" ? 0.25 : 0) +
            Math.max(
              0,
              ...refs.map((ref) =>
                ref === texts[i] ? 1 : ref.includes(texts[i]) ? texts[i].length / ref.length : 0,
              ),
            )
          );
        }),
      ) -
      selector.length * 0.002;
    if (score > high) {
      high = score;
      best = selector;
    }
  }
  return best;
}

function analyze(row: Input, title: string, prior?: Template) {
  const { page, hint } = row;
  const heading = unique(page, title);
  const reference = grams(hint?.text ?? "");
  const raw = unique(page, hint?.selector ?? "");
  const exclusions = new Map<Element, string>();
  for (const el of page.querySelectorAll("script,style,noscript")) el.remove();
  for (const el of page.querySelectorAll(noise + ",time,h1,h2,[class],[id]")) {
    if (!textOf(el)) continue;
    const matched = noise.split(",").find((s) => el.matches(s));
    // debug.removals.selector に "exact" などが入るため、元 DOM の要素から作り直す。
    const removed = hint?.removed.has(textOf(el)) && !hint.text.includes(textOf(el));
    const css =
      el === heading
        ? title
        : (matched ??
          (el.localName === "time"
            ? "time"
            : removed
              ? selectors(el).find((s) => /^[.#][\w-]+$/.test(s) && unique(page, s) === el)
              : undefined));
    if (css && (el === heading || !el.contains(heading))) {
      exclusions.set(el, css);
      el.replaceChildren();
    }
  }
  const candidates = new Map<Element, Candidate>();
  for (const node of page.querySelectorAll(containers)) {
    const text = textOf(node);
    if (text.length < 80 || node.closest(noise)) continue;
    const fp = features(node, heading);
    if (fp.linkRatio > 0.45) continue;
    const agreement = prior
      ? similarity(prior.fingerprint, fp)
      : overlap(grams(text), reference).f1;
    const score =
      0.74 * agreement +
      0.08 * fp.paragraphRatio +
      0.06 * Math.min(fp.paragraphs / 3, 1) +
      0.05 * Math.min(fp.length / 350, 1) +
      0.07 * (1 - fp.linkRatio) -
      0.35 * fp.linkRatio +
      (node === raw ? 0.015 : 0) -
      0.02 * Math.min(4, node.querySelectorAll(noise + ",h1,time").length);
    candidates.set(node, { node, fp, score, text, agreement });
  }
  return { page, candidates, exclusions, heading };
}

function rank(rows: Input[], title: string, prior?: Template) {
  const pages = rows.map((row) => analyze(row, title, prior));
  const pool = new Set<string>();
  const previous = prior?.detail.body?.[0];
  if (previous) pool.add(previous);
  // 候補は先頭記事から作る。残りは同じ CSS で一意に取れることが必要。
  for (const c of [...pages[0].candidates.values()]
    .sort((a, b) => b.score - a.score)
    .slice(0, 20)) {
    selectors(c.node).forEach((s) => pool.add(s));
  }
  const ranked = [];
  for (const selector of pool) {
    const matches: Candidate[] = [];
    for (const { page, candidates } of pages) {
      const node = unique(page, selector);
      const match = node && candidates.get(node);
      if (!match) break;
      matches.push(match);
    }
    if (matches.length !== rows.length) continue;
    const common =
      matches.length === 1
        ? 0
        : mean(
            matches.map((m, i) => {
              const other = matches[(i + 1) % matches.length];
              return overlap(grams(m.text), grams(other.text)).f1;
            }),
          );
    const exclude = new Set<string>();
    const counts = matches.map(({ node }, i) => {
      let count = 0;
      for (const [el, css] of pages[i].exclusions) {
        if (node.contains(el)) {
          count++;
          exclude.add(css);
        }
      }
      return count;
    });
    // ある記事で見つけた除外が別の記事の本文まで消す場合は、その除外を採用しない。
    for (const css of exclude) {
      if (
        matches.some(
          ({ node }) =>
            node.closest(css) || [...node.querySelectorAll(css)].some((el) => textOf(el)),
        )
      )
        exclude.delete(css);
    }
    const score =
      mean(matches.map((m) => m.score)) -
      0.28 * common -
      0.015 * mean(counts) -
      0.001 * selector.length +
      (selector.startsWith(".") ? 0.012 : 0);
    ranked.push({
      selector,
      score,
      common,
      matches,
      exclude: [...exclude],
      minAgreement: Math.min(...matches.map((m) => m.agreement)),
    });
  }
  ranked.sort((a, b) => b.score - a.score);
  return ranked;
}

export function learnDetail(samples: Sample[], previous?: Template, hints?: Hint[]) {
  if (!samples.length) throw Error("保存済みの HTML 記事が必要です");
  const origin = new URL(samples[0].url).origin;
  if (
    samples.some((s) => new URL(s.url).origin !== origin) ||
    (previous && previous.origin !== origin)
  )
    throw new DetailInferenceError("異なる origin の記事・テンプレートは混ぜられません");
  const inputs = (hints?: Hint[]) =>
    samples.map((sample, i) => ({ sample, page: documentOf(sample), hint: hints?.[i] }));
  function attempt(prior?: Template) {
    const refs = prior ? undefined : (hints ?? samples.map(discover));
    const rows = inputs(refs);
    try {
      const title = titleFor(rows);
      const ranked = rank(rows, title, prior);
      const winner = ranked[0];
      if (!title || !winner) return;
      const old = ranked.find((r) => r.selector === prior?.detail.body?.[0]);
      const healthy =
        old &&
        prior &&
        old.minAgreement >= 0.79 &&
        old.score >= winner.score - 0.035 &&
        old.matches.every(
          (m) =>
            m.fp.length >= prior.fingerprint.length * 0.5 &&
            m.fp.linkRatio < prior.fingerprint.linkRatio + 0.12,
        ) &&
        title === prior.detail.title &&
        old.exclude.every((s) => prior.detail.exclude?.includes(s));
      const chosen = healthy ? old : winner;
      if (
        prior &&
        !healthy &&
        (chosen.minAgreement < 0.68 ||
          chosen.common > 0.7 ||
          chosen.matches.some((m) => m.fp.length < prior.fingerprint.length * 0.45))
      )
        return;
      const date = rows.every(({ page }) => unique(page, "time")) ? "time" : undefined;
      const detail: Detail = healthy
        ? prior.detail
        : { title, body: [chosen.selector], exclude: chosen.exclude, date };
      const template: Template = {
        origin,
        detail,
        fingerprint: summarize(chosen.matches.map((m) => m.fp)),
        sampleCount: samples.length,
      };
      const review = [];
      if (samples.length < 2) review.push("記事が1件のみ");
      if (chosen.common > 0.7) review.push("記事間の共通テキストが多い");
      if (chosen.minAgreement < 0.55) review.push(LOW_AGREEMENT);
      return {
        template,
        method: healthy ? "reuse" : prior ? "similo" : previous ? "defuddle-fallback" : "defuddle",
        review,
        referenceSelectors: refs?.map((h) => h.selector),
        candidates: ranked
          .slice(0, 5)
          .map(({ selector, score, common, minAgreement, matches }) => ({
            selector,
            score,
            common,
            minAgreement,
            lengths: matches.map((m) => m.fp.length),
            linkRatios: matches.map((m) => m.fp.linkRatio),
          })),
      };
    } finally {
      rows.forEach((row) => row.page.defaultView?.close());
    }
  }
  const result = (previous && attempt(previous)) || attempt();
  if (!result) throw new DetailInferenceError("全記事で一意な見出しと本文を推定できません");
  return result;
}
