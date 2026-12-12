// 日本語の合成サイト。先頭3記事で定義を作り、後ろの2記事だけで採点する。
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { extractArticle, extractListItems } from "../src/selectors.ts";
import { RESULTS_DIR } from "../survey/results.ts";
import { compact, documentOf } from "./dom.ts";
import { generate, saveJson } from "./generator.ts";

const announcements = [
  [
    "図書館の開館時間を延長します",
    "冬休みの学習席の利用が増えることから、中央図書館は夜八時まで開館します。",
    "夕方からの学習室の利用には、受付での整理券の受け取りが必要です。",
  ],
  [
    "河川敷で野鳥の観察会を開催",
    "市内を流れる川の土手を散策しながら、越冬のため北からやってきた鳥を探します。",
    "双眼鏡は当日に貸し出します。足元が滑りやすいため歩きやすい靴でお越しください。",
  ],
  [
    "廃食油の回収場所が増えます",
    "ご家庭の天ぷら油を資源として活用するため、市役所と各支所に回収箱を設けます。",
    "十分に冷ましてから空のペットボトルに入れ、ふたをしっかり閉めてください。",
  ],
  [
    "駅前広場の通行ルートが変わります",
    "駅東口の広場では排水管の交換工事に伴い、バス乗り場へ向かう通路を変更します。",
    "車いすをご利用の方は、南側エレベーターから仮設の通路へお進みください。",
  ],
  [
    "市民農園の利用者を募集します",
    "農業に親しむ機会を広げるため、市の北部に整備した畑を一区画ずつ貸し出します。",
    "希望者が定員を超える場合は抽選を行い、その結果を郵便で通知します。",
  ],
];
const seed = "https://press.example/news/";
const crawlDate = "2026-12-01";
const code = "G1-101";
const articles = announcements.map(([title, start, end], i) => ({
  title,
  url: seed + (101 + i),
  date: "2026-11-" + (25 - i),
  paragraphs: [start.repeat(3), end.repeat(3), start + end],
}));

function html(i: number, changed: boolean) {
  const { title, url, paragraphs } = articles[i];
  const tag = changed ? "section" : "div";
  const cls = changed ? "article-content" : "entry-content";
  return `<!doctype html><title>${title} | 市の広報</title>
    <body class="postid-${101 + i}"><header><h1>市の広報</h1></header>
    <main><article id="post-${101 + i}"><h2 class="headline">${title}</h2>
    <${tag} class="${cls}"><p>${paragraphs[0]}</p>
      <div class="share"><a href="${url}">このページを共有</a></div>
      <p>${paragraphs[1]}</p><p>${paragraphs[2]}</p>
      <div class="related"><a href="/other">別のお知らせ</a></div>
    </${tag}>
    ${changed ? '<div class="entry-content"><a href="/links">' + "古いリンク集".repeat(50) + "</a></div>" : ""}
    </article><aside>新着一覧</aside></main></body>`;
}

const listing = `<nav><ul><li><a href="/">トップ</a></li></ul></nav><ul id="news">${articles
  .map((a) => `<li><time>${a.date}</time><a href="${a.url}">${a.title}</a></li>`)
  .join("")}</ul>`;

export async function experiment(output: string) {
  await mkdir(output, { recursive: true });
  const run = await mkdtemp(resolve(output, "experiment-"));
  async function build(
    changed: boolean,
    previous?: Awaited<ReturnType<typeof generate>>["template"],
  ) {
    const work = resolve(run, changed ? "redesign" : "original");
    await mkdir(work);
    const pages: Record<string, unknown> = { [seed]: { status: 200, file: "list.html" } };
    await writeFile(resolve(work, "list.html"), listing);
    for (let i = 0; i < 3; i++) {
      const file = i + ".html";
      await writeFile(resolve(work, file), html(i, changed));
      pages[articles[i].url] = { status: 200, file };
    }
    await saveJson(resolve(work, "pages.json"), { crawlDate, pages });
    return await generate({ code, seed, work, output: run, previous });
  }
  const original = await build(false);
  const changed = await build(true, original.template);

  function evaluate(label: string, result: typeof original, redesigned: boolean) {
    const { site } = result;
    const page = documentOf({ url: seed, html: listing });
    const { items } = extractListItems({ page, pageUrl: seed, site, crawlDate });
    const listCorrect =
      items.length === articles.length &&
      items.every(
        (item, i) =>
          item.url === articles[i].url &&
          item.siteDate === articles[i].date &&
          item.listTitleNorm === articles[i].title,
      );
    const scores = articles.slice(3).map((a, i) => {
      const page = documentOf({ url: a.url, html: html(i + 3, redesigned) });
      const count = page.querySelectorAll(site.detail.body![0]).length;
      const actual = extractArticle({ page, pageUrl: a.url, site, crawlDate });
      return {
        count,
        title: actual.titleFromSelector && actual.title === a.title,
        body: compact(actual.body) === compact(a.paragraphs.join("")),
        missingEnd: !actual.body.includes(a.paragraphs.at(-1)!),
        noise: /別のお知らせ|共有|古いリンク集/.test(actual.body),
      };
    });
    return { label, listCorrect, selector: site.detail.body![0], method: result.method, scores };
  }
  const cases = [
    evaluate("original", original, false),
    evaluate("stale", original, true),
    evaluate("repaired", changed, true),
  ];
  await saveJson(resolve(run, "evaluation.json"), cases);
  return { run, cases };
}
if (import.meta.main) console.log(JSON.stringify(await experiment(RESULTS_DIR), null, 2));
