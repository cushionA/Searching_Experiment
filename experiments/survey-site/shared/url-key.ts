const TRACKING_PARAMS = new Set([
  "fbclid",
  "gclid",
  "dclid",
  "yclid",
  "msclkid",
  "mc_cid",
  "mc_eid",
  "_ga",
  "_gl",
]);

/**
 * URL を、同じ記事かどうかの判定に使うキーにそろえる（設計書 09 の 3.6 の `url_key`）。
 * スキームを https に統一し、末尾の `/` とフラグメントを除き、追跡用のクエリを除く。
 * クローラ（一覧の照合・Closer）と取り込みが同じ関数を使う。
 *
 * @returns 正規化した URL
 * @throws TypeError `http(s)://` で始まる URL として読めないとき
 */
export function urlKey(url: string): string {
  const parsed = new URL(url);
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new TypeError(`http(s) の URL ではありません: ${url}`);
  }

  // 追跡用のクエリを除く（残すクエリの順番は変えない。順番が意味を持つサイトがあるため）
  const query = [...parsed.searchParams]
    .filter(([name]) => !isTrackingParam(name))
    .map(([name, value]) => `${encodeURIComponent(name)}=${encodeURIComponent(value)}`)
    .join("&");

  // 末尾の `/` を除く（ルートの `/` も除き、`https://example.go.jp` にする）
  const path = parsed.pathname.replace(/\/+$/, "");

  return `https://${parsed.host}${path}${query === "" ? "" : `?${query}`}`;
}

/** 記事の内容に関係しない、流入元の計測用のクエリかどうか。 */
function isTrackingParam(name: string): boolean {
  const lower = name.toLowerCase();
  return lower.startsWith("utm_") || TRACKING_PARAMS.has(lower);
}
