/**
 * 一覧のタイトルを、新着の判定に使う比較用の文字列にそろえる（設計書 03 の 4.2）。
 * 全角と半角・連続する空白の違いだけで、同じ記事が別の記事に見えないようにするため。
 *
 * @returns 正規化した文字列。空の文字列は `''` のまま返す
 *   （そのサイトは URL だけで判定する形になる）
 */
export function normalizeListTitle(text: string): string {
  return text.trim().normalize("NFKC").replace(/\s+/g, " ");
}
