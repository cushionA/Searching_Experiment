export function csvLine(length: number, ...values: (string | number | null | undefined)[]) {
  // 見出しや題名を表計算ソフトで式として実行しない。
  const cells = Array.from({ length }, (_, i) => {
    const text = String(values[i] ?? "").replace(/[\r\n]+/g, " ");
    return '"' + (/^\s*[=+@-]/u.test(text) ? "'" : "") + text.replaceAll('"', '""') + '"';
  });
  return cells.join(",") + "\r\n";
}
