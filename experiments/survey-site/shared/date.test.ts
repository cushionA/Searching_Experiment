import { describe, expect, it } from "vitest";
import { getWeekStart, isMonday } from "./date.ts";

describe("getWeekStart", () => {
  it("JST 基準で月曜日を返す", () => {
    // 2026-11-22(日) 23:00 JST → 週の月曜は 11-16
    expect(getWeekStart(new Date("2026-11-22T14:00:00Z"))).toBe("2026-11-16");
    // 2026-11-23(月) 00:30 JST（UTC では日曜）→ 11-23
    expect(getWeekStart(new Date("2026-11-22T15:30:00Z"))).toBe("2026-11-23");
    expect(isMonday("2026-11-23")).toBe(true);
  });
});
