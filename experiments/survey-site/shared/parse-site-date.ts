/** 元号の元年の西暦（元年 = この値）。 */
const ERA_START_YEAR: Record<string, number> = {
  令和: 2019,
  R: 2019,
  平成: 1989,
  H: 1989,
  昭和: 1926,
  S: 1926,
};

type DateParts = { year: number; month: number; day: number };

/**
 * サイトに表示された日付を読み取る（設計書 03 の 4.2「日付の解析」）。
 * 西暦（`2027/04/05`・`2027年4月5日`）、和暦（`令和9年4月5日`・`R9.4.5`。`Ｒ８．１２． １` のように区切りの前後に空白があってもよい）、年なし（`4月5日`）
 * に対応する。
 * 文字列の中に日付が複数あれば、既定では最初に見つかった書式のものを使う。
 * `options.last` が真なら、書式を問わず、文字列の中で最も後ろにある年つきの日付を使う
 * （題に実施日があり、掲載日が末尾の括弧にあるサイト用）。
 *
 * @param text 一覧や記事ページから取り出した文字列（前後に日付以外の文字があってもよい）
 * @param crawlDate クロール日（JST の `YYYY-MM-DD`）。
 *   年なしの日付の年を補うのと、未来の日付を除くのに使う
 * @param options `last`: 日付が複数あるとき、最も後ろの日付を使う（`list.dateLast`）
 * @returns `YYYY-MM-DD`。解析できないとき、実在しない日付のとき、クロール日より後のときは `null`。
 *          古い日付はそのまま返す（遡及掲載の可能性があるため）
 */
export function parseSiteDate(
  text: string,
  crawlDate: string,
  options: { last?: boolean } = {},
): string | null {
  const normalized = text.normalize("NFKC");

  // 年のある日付（西暦 → 和暦の順に探す）は、クロール日より後なら採用しない
  const withYear = options.last
    ? findLastDateWithYear(normalized)
    : (findWesternDate(normalized) ?? findJapaneseEraDate(normalized));
  if (withYear !== null) {
    const date = toIsoDate(withYear);
    return date !== null && date <= crawlDate ? date : null;
  }

  // 年なしの日付は、クロール日の年を補う。未来になるなら前年にする
  const monthDay = findMonthDay(normalized);
  if (monthDay !== null) {
    const crawlYear = Number(crawlDate.slice(0, 4));
    const thisYear = toIsoDate({ ...monthDay, year: crawlYear });
    if (thisYear !== null && thisYear <= crawlDate) {
      return thisYear;
    }
    return toIsoDate({ ...monthDay, year: crawlYear - 1 });
  }

  return null;
}

const WESTERN_PATTERNS = [
  /(\d{4})\s*年\s*(\d{1,2})\s*月\s*(\d{1,2})\s*日/,
  /(?<!\d)(\d{4})[/.-](\d{1,2})[/.-](\d{1,2})(?!\d)/,
];
const ERA_PATTERNS = [
  /(令和|平成|昭和)\s*(元|\d{1,2})\s*年\s*(\d{1,2})\s*月\s*(\d{1,2})\s*日/,
  /(?<![A-Za-z])([RHS])\s*(\d{1,2})\s*[/.-]\s*(\d{1,2})\s*[/.-]\s*(\d{1,2})(?!\d)/i,
];

/** 書式を問わず、文字列の中で最も後ろにある年つきの日付を探す。同じ位置なら西暦を優先する。 */
function findLastDateWithYear(text: string): DateParts | null {
  const lastOf = (patterns: RegExp[]) =>
    patterns
      .flatMap((pattern) => [...text.matchAll(new RegExp(pattern, "gi"))])
      .reduce<RegExpMatchArray | null>(
        (last, match) => (last === null || (match.index ?? 0) > (last.index ?? 0) ? match : last),
        null,
      );
  const western = lastOf(WESTERN_PATTERNS);
  const era = lastOf(ERA_PATTERNS);
  if (era !== null && (western === null || (era.index ?? 0) > (western.index ?? 0))) {
    return eraMatchToParts(era);
  }
  return western === null ? null : toParts(western[1], western[2], western[3]);
}

/** `2027/04/05`・`2027-4-5`・`2027.4.5`・`2027年4月5日` を探す。 */
function findWesternDate(text: string): DateParts | null {
  const match =
    text.match(WESTERN_PATTERNS[0] as RegExp) ?? text.match(WESTERN_PATTERNS[1] as RegExp);
  return match ? toParts(match[1], match[2], match[3]) : null;
}

/** `令和9年4月5日`・`令和元年5月1日`・`R9.4.5` を探し、西暦の年に直す。 */
function findJapaneseEraDate(text: string): DateParts | null {
  const match = text.match(ERA_PATTERNS[0] as RegExp) ?? text.match(ERA_PATTERNS[1] as RegExp);
  return match ? eraMatchToParts(match) : null;
}

/** 和暦の正規表現の一致（元号・年・月・日）を、西暦の年月日にする。 */
function eraMatchToParts(match: RegExpMatchArray): DateParts | null {
  const eraStart = ERA_START_YEAR[(match[1] ?? "").toUpperCase()];
  const eraYear = match[2] === "元" ? 1 : Number(match[2]);
  if (eraStart === undefined) {
    return null;
  }
  return toParts(String(eraStart + eraYear - 1), match[3], match[4]);
}

/** `4月5日` を探す（年は呼び出し側が補う）。 */
function findMonthDay(text: string): Omit<DateParts, "year"> | null {
  const match = text.match(/(\d{1,2})\s*月\s*(\d{1,2})\s*日/);
  return match ? { month: Number(match[1]), day: Number(match[2]) } : null;
}

function toParts(year?: string, month?: string, day?: string): DateParts {
  return { year: Number(year), month: Number(month), day: Number(day) };
}

/** 年月日を `YYYY-MM-DD` にする。実在しない日付（2月30日など）は `null`。 */
function toIsoDate({ year, month, day }: DateParts): string | null {
  const date = new Date(Date.UTC(year, month - 1, day));
  const isReal =
    date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
  return isReal ? date.toISOString().slice(0, 10) : null;
}
