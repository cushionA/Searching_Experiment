import { expect, it } from "vitest";
import { blankOf, eligibility } from "./prepare.ts";
import { articleOf, dice, jaccard } from "./grade.ts";
import { parseRobots, robotsAllows } from "./robots.ts";
import { familyOf } from "./train-list.ts";

it("ブランクには seed とサイト名だけを残し、セレクタと描画方式を渡さない", () => {
  const gold = {
    meta: { original_no: 1, site_name: "通販", domain: "a.example", seed_url: "https://a.example/news", rendering: "dynamic" },
    list_page: { article_url: { selector: "ul a" } },
    detail_page: { content: { body: [{ selector: ".body" }] } },
  };
  const blank = blankOf(gold as never);
  expect(JSON.stringify(blank)).not.toMatch(/ul a|\.body|dynamic/);
  expect(blank.meta.seed_url).toBe("https://a.example/news");
  expect(eligibility(gold as never)).toBe("ok");
  expect(eligibility({ ...gold, intermediate_page: { external: "internal" } } as never)).toBe(
    "intermediate_page",
  );
});

it("robots.txt は User-agent: * の最長一致で判定する", () => {
  const rules = parseRobots("User-agent: Googlebot\nDisallow: /\n\nUser-agent: *\nDisallow: /private\nAllow: /private/open\nDisallow: /*.pdf$\n");
  expect(robotsAllows(rules, "https://a.example/news")).toBe(true);
  expect(robotsAllows(rules, "https://a.example/private/x")).toBe(false);
  expect(robotsAllows(rules, "https://a.example/private/open/1")).toBe(true);
  expect(robotsAllows(rules, "https://a.example/a/b.pdf")).toBe(false);
});

it("採点は本番と同じく除外セレクタと script を除き、入れ子の本文を二重に数えない", () => {
  const html = `<h1>題</h1><div class="body"><p class="lead">本文です</p><div class="ad">広告</div><script>x</script></div>`;
  const r = articleOf(html, "https://a.example/1", {
    meta: { seed_url: "" },
    list_page: {},
    detail_page: { title: { selector: "h1" }, content: { body: [{ selector: ".body" }, { selector: ".lead" }] } },
    excluded_selectors: [{ selector: ".ad" }],
  });
  expect(r).toEqual({ title: "題", body: "本文です" });
  expect(dice("本文です", "本文です")).toBe(1);
  expect(jaccard(["https://a.example/1", "https://a.example/2"], ["https://a.example/1"])).toBe(0.5);
});

it("交差検証の単位は登録ドメイン", () => {
  expect(familyOf("news.a.example.com")).toBe("example.com");
  expect(familyOf("www.city.example.lg.jp")).toBe("example.lg.jp");
  expect(familyOf("news.example.co.jp")).toBe("example.co.jp");
});
