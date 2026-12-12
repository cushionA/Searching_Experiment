import { type } from "arktype";
import { describe, expect, it } from "vitest";
import { crawlSiteSchema, siteForSeed, withoutChildLists } from "./crawl-site.ts";

/** 必須の項目だけを持つ、html の seed が1つの定義。 */
function minimalSite() {
  return {
    code: "C-001",
    name: "金融庁 報道発表資料",
    publisherOrder: 10,
    url: "https://www.fsa.go.jp/",
    isEnabled: true,
    seeds: [{ url: "https://www.fsa.go.jp/news/index.html", format: "html" }],
    browser: "axios",
    proxy: "internal",
    list: { articleLink: "#main a" },
    detail: { title: "#main h1" },
  };
}

/** 検証の失敗の文面。成功なら null。 */
function validationError(site: unknown): string | null {
  const result = crawlSiteSchema(site);
  return result instanceof type.errors ? result.summary : null;
}

describe("crawlSiteSchema", () => {
  it("必須の項目だけの定義のとき、検証に通ること", () => {
    expect(validationError(minimalSite())).toBeNull();
  });

  it("設計書 3.2 の例の定義のとき、検証に通ること", () => {
    const example = {
      code: "C-001",
      name: "金融庁 報道発表資料",
      publisher: "金融庁",
      publisherOrder: 10,
      url: "https://www.fsa.go.jp/",
      isEnabled: true,
      seeds: [
        { url: "https://www.fsa.go.jp/fsaNewsListAll_rss2.xml", format: "rss" },
        { url: "https://www.fsa.go.jp/news/index.html", format: "html" },
      ],
      browser: "axios",
      proxy: "internal",
      list: {
        format: "html",
        item: "#main ul.news-list li",
        articleLink: "a",
        date: ".date",
        articleUrlPattern: "^https://www\\.fsa\\.go\\.jp/news/r\\d+/",
        maxPages: 1,
      },
      detail: {
        title: "#main h1",
        body: ["#main .contents"],
        exclude: [".breadcrumb", ".pagetop"],
      },
      pdf: { maxFiles: 5 },
      notes: "報道発表のみ。審議会資料は対象外（2026/12/04 合意）",
    };

    expect(validationError(example)).toBeNull();
  });

  it("seed がすべて rss のとき、list がなくても検証に通ること", () => {
    const { list: _list, ...withoutList } = minimalSite();
    const site = {
      ...withoutList,
      seeds: [{ url: "https://www.fsa.go.jp/rss.xml", format: "rss" }],
    };

    expect(validationError(site)).toBeNull();
  });

  it.each([
    ["code", "C-1"],
    ["code", "G1-001"],
    ["name", ""],
    ["publisherOrder", 0],
    ["publisherOrder", 1000],
    ["publisherOrder", 1.5],
    ["url", "www.fsa.go.jp"],
    ["isEnabled", "true"],
    ["browser", "puppeteer"],
    ["proxy", "aws"],
    ["seeds", []],
  ])("%s が %j のとき、その項目の検証に失敗すること", (key, value) => {
    expect(validationError({ ...minimalSite(), [key]: value })).toContain(key);
  });

  it.each([
    "code",
    "name",
    "publisherOrder",
    "url",
    "isEnabled",
    "seeds",
    "browser",
    "proxy",
    "detail",
  ])("必須の %s がないとき、検証に失敗すること", (key) => {
    const site: Record<string, unknown> = minimalSite();
    delete site[key];

    expect(validationError(site)).toContain(key);
  });

  it("seed が 11 件のとき、検証に失敗すること", () => {
    const seeds = Array.from({ length: 11 }, (_, i) => ({
      url: `https://www.fsa.go.jp/news/${i}.html`,
      format: "html",
    }));

    expect(validationError({ ...minimalSite(), seeds })).toContain("seeds");
  });

  it("seed の format が rss でも html でもないとき、検証に失敗すること", () => {
    const seeds = [{ url: "https://www.fsa.go.jp/news/index.html", format: "atom" }];

    expect(validationError({ ...minimalSite(), seeds })).toContain("format");
  });

  it("同じ URL の seed が2つあるとき、検証に失敗すること", () => {
    const seed = { url: "https://www.fsa.go.jp/news/index.html", format: "html" };

    expect(
      validationError({ ...minimalSite(), seeds: [seed, { ...seed, format: "rss" }] }),
    ).toContain("seeds");
  });

  it("記事 URL の読み取り元に onclick を指定したとき、検証に通ること", () => {
    const site = {
      ...minimalSite(),
      list: { articleLink: "div.row", articleUrlSource: "onclick" },
    };

    expect(validationError(site)).toBeNull();
  });

  it("記事 URL の読み取り元に srcParam を指定したとき、検証に通ること", () => {
    const site = {
      ...minimalSite(),
      list: { articleLink: "a.tile", articleUrlSource: "srcParam" },
    };
    expect(validationError(site)).toBeNull();
  });

  it("記事 URL の読み取り元が href でも onclick でもないとき、検証に失敗すること", () => {
    const site = {
      ...minimalSite(),
      list: { articleLink: "div.row", articleUrlSource: "data-url" },
    };

    expect(validationError(site)).toContain("articleUrlSource");
  });

  it("html の seed があるのに list.articleLink がないとき、検証に失敗すること", () => {
    const { list: _list, ...withoutList } = minimalSite();

    expect(validationError({ ...minimalSite(), list: {} })).toContain("list.articleLink");
    expect(validationError(withoutList)).toContain("list.articleLink");
  });

  it.each(["date", "title"])(
    "list.%s があるのに list.item がないとき、検証に失敗すること",
    (key) => {
      const list = { articleLink: "a", [key]: ".x" };

      expect(validationError({ ...minimalSite(), list })).toContain("list.item");
    },
  );

  it.each([
    ["list", "maxPages", 0],
    ["list", "maxPages", 21],
    ["list", "articleUrlPattern", "([a-z"],
    ["list", "browser", "puppeteer"],
    ["list", "titleBefore", "h2"],
    ["list", "titleColumnHeader", "yes"],
    ["detail", "titleFromList", "yes"],
    ["detail", "browser", "puppeteer"],
    ["detail", "body", "#main"],
    ["pdf", "maxFiles", 0],
    ["pdf", "maxFiles", 11],
  ])("%s.%s が %j のとき、その項目の検証に失敗すること", (group, key, value) => {
    const base: Record<string, object | undefined> = {
      list: minimalSite().list,
      detail: minimalSite().detail,
      pdf: {},
    };
    const site = { ...minimalSite(), [group]: { ...base[group], [key]: value } };

    expect(validationError(site)).toContain(`${group}.${key}`);
  });

  it("detail.title がないとき、検証に失敗すること", () => {
    expect(validationError({ ...minimalSite(), detail: {} })).toContain("detail.title");
  });

  it("一覧の構造を広げる項目（dateBefore・allLinks・keepFragment・titleBefore・titleColumnHeader・fragmentSection・titleFromList）を書いたとき、検証に通ること", () => {
    const site = {
      ...minimalSite(),
      list: {
        item: "dl.news > dd",
        articleLink: "a",
        dateBefore: "dl.news > dt",
        allLinks: true,
        keepFragment: true,
        title: "td:first-child",
        titleBefore: ["h1", "h2"],
        titleColumnHeader: true,
      },
      detail: { title: "h2", fragmentSection: true, titleFromList: true },
    };

    expect(validationError(site)).toBeNull();
  });

  it("list.allLinks が真偽値でないとき、検証に失敗すること", () => {
    const site = { ...minimalSite(), list: { articleLink: "a", allLinks: "yes" } };

    expect(validationError(site)).toContain("list.allLinks");
  });

  describe("seed ごとの list", () => {
    const seedA = "https://www.fsa.go.jp/news/a.html";
    const seedB = "https://www.fsa.go.jp/news/b.html";

    it("サイトの list に articleLink がなくても、html の seed ごとに重ねた list にあれば、検証に通ること", () => {
      const site = {
        ...minimalSite(),
        seeds: [
          { url: seedA, format: "html", list: { articleLink: "#a a" } },
          { url: seedB, format: "html", list: { item: "tr", articleLink: "a", date: "td" } },
        ],
        list: { maxPages: 1 },
      };

      expect(validationError(site)).toBeNull();
    });

    it("重ねた list に articleLink がない html の seed があるとき、検証に失敗すること", () => {
      const site = {
        ...minimalSite(),
        seeds: [
          { url: seedA, format: "html", list: { articleLink: "#a a" } },
          { url: seedB, format: "html" },
        ],
        list: { maxPages: 1 },
      };

      expect(validationError(site)).toContain("articleLink");
    });

    it("seed の list の date に対して、サイトの list の item があるとき、検証に通ること", () => {
      const site = {
        ...minimalSite(),
        seeds: [{ url: seedA, format: "html", list: { date: ".date" } }],
        list: { item: "li", articleLink: "a" },
      };

      expect(validationError(site)).toBeNull();
    });

    it("seed の list に date があり、重ねた list に item がないとき、検証に失敗すること", () => {
      const site = {
        ...minimalSite(),
        seeds: [{ url: seedA, format: "html", list: { date: ".date" } }],
      };

      expect(validationError(site)).toContain("item");
    });

    it("seed の list の項目の型が不正なとき、検証に失敗すること", () => {
      const site = {
        ...minimalSite(),
        seeds: [{ url: seedA, format: "html", list: { maxPages: 0 } }],
      };

      expect(validationError(site)).toContain("maxPages");
    });
  });

  describe("list.rowAsArticle", () => {
    it("行のセレクタがあれば、articleLink がなくても検証に通ること", () => {
      const site = { ...minimalSite(), list: { item: "#main h2", rowAsArticle: true } };

      expect(validationError(site)).toBeNull();
    });

    it("行のセレクタがないとき、検証に失敗すること", () => {
      const site = { ...minimalSite(), list: { rowAsArticle: true } };

      expect(validationError(site)).toContain("list.item");
    });
  });

  describe("list.pageAsArticle", () => {
    it("本文のセレクタがあれば、articleLink も item もなくても検証に通ること", () => {
      const site = {
        ...minimalSite(),
        list: { pageAsArticle: true },
        detail: { title: "h1", body: ["main"] },
      };

      expect(validationError(site)).toBeNull();
    });

    it("本文のセレクタがないとき、検証に失敗すること", () => {
      const site = { ...minimalSite(), list: { pageAsArticle: true }, detail: { title: "h1" } };

      expect(validationError(site)).toContain("detail.body");
    });
  });

  describe("list.childLists（入口のページから子の一覧ページを辿る）", () => {
    const hubList = { childLists: "#content h3 a", articleLink: "#content a" };

    it("入口のセレクタと、辿る子のページの上限を指定したとき、検証に通ること", () => {
      const site = { ...minimalSite(), list: { ...hubList, maxChildLists: 30 } };

      expect(validationError(site)).toBeNull();
    });

    it.each([0, 101])("辿る子のページの上限が %i のとき、検証に失敗すること", (maxChildLists) => {
      const site = { ...minimalSite(), list: { ...hubList, maxChildLists } };

      expect(validationError(site)).toContain("maxChildLists");
    });
  });

  describe("list.watchPdfContent", () => {
    it("ページ全体を記事にする一覧（pageAsArticle）で指定したとき、検証に通ること", () => {
      const site = {
        ...minimalSite(),
        list: { pageAsArticle: true, watchPdfContent: true },
        detail: { title: "h1", body: ["main"] },
      };

      expect(validationError(site)).toBeNull();
    });

    it("pageAsArticle がないのに指定したとき、検証に失敗すること", () => {
      const site = { ...minimalSite(), list: { articleLink: "a", watchPdfContent: true } };

      expect(validationError(site)).toContain("list.pageAsArticle");
    });
  });

  it("記事リンクが行そのもの（:scope）なのに list.item がないとき、検証に失敗すること", () => {
    const site = { ...minimalSite(), list: { articleLink: ":scope" } };

    expect(validationError(site)).toContain("list.item");
  });
});

describe("siteForSeed", () => {
  const seedUrl = "https://www.fsa.go.jp/news/index.html";

  it("seed に list があるとき、サイトの list に項目単位で重ねた定義を返すこと", () => {
    const site = crawlSiteSchema.assert({
      ...minimalSite(),
      seeds: [
        { url: seedUrl, format: "html", list: { item: "tr", date: "td", browser: "playwright" } },
      ],
      list: { articleLink: "a", maxPages: 2 },
    });

    expect(siteForSeed(site, seedUrl).list).toEqual({
      articleLink: "a",
      maxPages: 2,
      item: "tr",
      date: "td",
      browser: "playwright",
    });
  });

  it.each([
    ["seed に list がない", seedUrl],
    ["取得定義にない seed の URL を渡した", "https://www.fsa.go.jp/other.html"],
  ])("%sとき、元の定義をそのまま返すこと", (_name, url) => {
    const site = crawlSiteSchema.assert(minimalSite());

    expect(siteForSeed(site, url)).toBe(site);
  });
});

describe("withoutChildLists", () => {
  it("入口のページの指定があるとき、その指定だけを除き、list のほかの項目は残すこと", () => {
    const site = {
      ...minimalSite(),
      list: { childLists: "h3 a", maxChildLists: 5, articleLink: "#content a", maxPages: 2 },
    } as Parameters<typeof withoutChildLists>[0];

    expect(withoutChildLists(site).list).toEqual({ articleLink: "#content a", maxPages: 2 });
  });
});
