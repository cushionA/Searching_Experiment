import { describe, expect, it } from "vitest";
import { urlKey } from "./url-key.ts";

describe("urlKey", () => {
  it.each([
    ["スキームが http と https", "http://www.example.go.jp/news/1.html"],
    ["末尾に / がある", "https://www.example.go.jp/news/1.html/"],
    ["フラグメントがある", "https://www.example.go.jp/news/1.html#section2"],
    ["追跡用のクエリがある", "https://www.example.go.jp/news/1.html?utm_source=x&fbclid=abc"],
    ["ホストが大文字", "https://WWW.EXAMPLE.GO.JP/news/1.html"],
  ])("%sだけの違いのとき、同じキーになること", (_name, url) => {
    expect(urlKey(url)).toBe("https://www.example.go.jp/news/1.html");
  });

  it("記事を区別するクエリがあるとき、クエリを残して追跡用のクエリだけを除くこと", () => {
    expect(urlKey("https://www.example.go.jp/news?id=12&utm_medium=mail&page=2")).toBe(
      "https://www.example.go.jp/news?id=12&page=2",
    );
  });

  it("クエリの値が違うとき、別のキーになること", () => {
    expect(urlKey("https://www.example.go.jp/news?id=12")).not.toBe(
      urlKey("https://www.example.go.jp/news?id=13"),
    );
  });

  it("www の有無が違うとき、別のキーになること", () => {
    expect(urlKey("https://example.go.jp/news/1.html")).not.toBe(
      urlKey("https://www.example.go.jp/news/1.html"),
    );
  });

  it("ルートの URL のとき、末尾の / を除いたキーになること", () => {
    expect(urlKey("https://www.example.go.jp/")).toBe("https://www.example.go.jp");
  });

  it("日本語を含むパスのとき、エンコードの有無によらず同じキーになること", () => {
    expect(urlKey("https://www.example.go.jp/報道/1.html")).toBe(
      urlKey("https://www.example.go.jp/%E5%A0%B1%E9%81%93/1.html"),
    );
  });

  it.each(["mailto:info@example.go.jp", "javascript:void(0)", "/news/1.html", ""])(
    "http(s) の URL でない %s のとき、例外を投げること",
    (url) => {
      expect(() => urlKey(url)).toThrow(TypeError);
    },
  );
});
