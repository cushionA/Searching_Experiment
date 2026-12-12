import { describe, expect, it } from "vitest";
import { parseSiteDate } from "./parse-site-date.ts";

const CRAWL_DATE = "2027-04-06";

describe("parseSiteDate", () => {
  it.each([
    ["2027/04/05", "2027-04-05"],
    ["2027-4-5", "2027-04-05"],
    ["2027.4.5", "2027-04-05"],
    ["2027年4月5日", "2027-04-05"],
    ["２０２７年４月５日", "2027-04-05"],
    ["令和9年4月5日", "2027-04-05"],
    ["令和元年5月1日", "2019-05-01"],
    ["平成31年4月30日", "2019-04-30"],
    ["R9.4.5", "2027-04-05"],
    ["Ｒ８．１２． １", "2026-12-01"],
    ["R9. 4. 5", "2027-04-05"],
    ["掲載日：2027年4月5日（月）", "2027-04-05"],
  ])("%s のとき、%s と読み取ること", (text, expected) => {
    expect(parseSiteDate(text, CRAWL_DATE)).toBe(expected);
  });

  describe("last を指定したとき", () => {
    it("日付が2つあれば、最も後ろの日付を使うこと（題の実施日でなく、末尾の掲載日を読むため）", () => {
      const text = "令和8年4月1日実施のたばこ税の手持品課税について（令和9年4月2日）";

      expect(parseSiteDate(text, CRAWL_DATE, { last: true })).toBe("2027-04-02");
    });

    it("書式が違う日付が並ぶとき、書式を問わず最も後ろの日付を使うこと", () => {
      expect(parseSiteDate("2026/12/01 発表（令和9年4月2日）", CRAWL_DATE, { last: true })).toBe(
        "2027-04-02",
      );
      expect(parseSiteDate("令和9年4月2日 発表（2026/12/01）", CRAWL_DATE, { last: true })).toBe(
        "2026-12-01",
      );
    });

    it("最も後ろの日付がクロール日より後のとき、前の日付に代えず null を返すこと", () => {
      const text = "令和9年4月2日の掲載（令和9年5月1日）";

      expect(parseSiteDate(text, CRAWL_DATE, { last: true })).toBeNull();
    });

    it("日付が1つなら、指定しないときと同じ日付を使うこと", () => {
      expect(parseSiteDate("掲載日：2027年4月5日", CRAWL_DATE, { last: true })).toBe("2027-04-05");
    });

    it("年つきの日付がなければ、年なしの日付を読むこと", () => {
      expect(parseSiteDate("4月5日", CRAWL_DATE, { last: true })).toBe("2027-04-05");
    });
  });

  it("last を指定しないとき、日付が2つあれば最初の日付を使い、それが未来なら null を返すこと（掲載日があっても読まない）", () => {
    const text = "令和9年5月1日実施のたばこ税の手持品課税について（令和9年4月2日）";

    expect(parseSiteDate(text, CRAWL_DATE)).toBeNull();
    expect(parseSiteDate(text, CRAWL_DATE, { last: true })).toBe("2027-04-02");
  });

  it("クロール日と同じ日付のとき、その日付を返すこと", () => {
    expect(parseSiteDate("2027年4月6日", CRAWL_DATE)).toBe("2027-04-06");
  });

  it("クロール日より後の日付のとき、null を返すこと", () => {
    expect(parseSiteDate("2027年4月7日", CRAWL_DATE)).toBeNull();
  });

  it("何年も前の日付のとき、そのまま返すこと", () => {
    expect(parseSiteDate("2019年1月7日", CRAWL_DATE)).toBe("2019-01-07");
  });

  it("年なしの日付がクロール日以前のとき、クロール日の年を補うこと", () => {
    expect(parseSiteDate("4月5日", CRAWL_DATE)).toBe("2027-04-05");
  });

  it("年なしの日付がクロール日の年だと未来になるとき、前年にすること", () => {
    expect(parseSiteDate("12月28日", "2027-01-04")).toBe("2026-12-28");
  });

  it.each([
    ["日付のない文字列", "新着情報"],
    ["空の文字列", ""],
    ["実在しない日付", "2027年2月30日"],
    ["月が 13", "2027/13/01"],
    ["年と月だけ", "2027年4月"],
  ])("%sのとき、null を返すこと", (_name, text) => {
    expect(parseSiteDate(text, CRAWL_DATE)).toBeNull();
  });
});
