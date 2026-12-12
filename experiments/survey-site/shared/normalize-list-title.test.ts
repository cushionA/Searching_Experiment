import { describe, expect, it } from "vitest";
import { normalizeListTitle } from "./normalize-list-title.ts";

describe("normalizeListTitle", () => {
  it.each([
    ["全角の英数字と半角の英数字", "ＮＩＳＡ２０２７について", "NISA2027について"],
    ["全角スペースと半角スペース", "報道発表　資料", "報道発表 資料"],
    ["連続する空白と改行", "報道発表 \n\t 資料", "報道発表 資料"],
    ["前後の空白", "  報道発表資料\n", "報道発表資料"],
  ])("%sの違いだけのとき、同じ文字列になること", (_name, input, expected) => {
    expect(normalizeListTitle(input)).toBe(expected);
  });

  it("空白だけのとき、空の文字列になること", () => {
    expect(normalizeListTitle(" 　\n")).toBe("");
  });

  it("タイトルに追記があるとき、元のタイトルと別の文字列になること", () => {
    expect(normalizeListTitle("報道発表資料（追記）")).not.toBe(normalizeListTitle("報道発表資料"));
  });
});
