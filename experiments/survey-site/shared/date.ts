const JST_OFFSET_MS = 9 * 60 * 60 * 1000;

/** Date を JST の YYYY-MM-DD に変換する */
export function toJstDateString(date: Date): string {
  return new Date(date.getTime() + JST_OFFSET_MS).toISOString().slice(0, 10);
}

/** YYYY-MM-DD に日数を加算する */
export function addDays(isoDate: string, days: number): string {
  const d = new Date(`${isoDate}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** 指定日（JST）を含む週の月曜日を YYYY-MM-DD で返す */
export function getWeekStart(date: Date): string {
  const isoDate = toJstDateString(date);
  const day = new Date(`${isoDate}T00:00:00Z`).getUTCDay();
  return addDays(isoDate, day === 0 ? -6 : 1 - day);
}

export function isMonday(isoDate: string): boolean {
  return new Date(`${isoDate}T00:00:00Z`).getUTCDay() === 1;
}
