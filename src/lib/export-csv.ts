/**
 * CSV helpers for audited exports.
 * Cells that a spreadsheet would treat as formulas (=, +, -, @, tab, CR) are prefixed with an
 * apostrophe to prevent CSV/formula injection from untrusted event data.
 */
const FORMULA_START = /^[=+\-@\t\r]/;

export function csvCell(value: unknown): string {
  if (value === null || value === undefined) return "";
  let s = typeof value === "string" ? value : String(value);
  if (FORMULA_START.test(s)) s = `'${s}`;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function toCsv(header: readonly string[], rows: readonly (readonly unknown[])[]): string {
  return [header, ...rows].map((r) => r.map(csvCell).join(",")).join("\r\n") + "\r\n";
}

/**
 * Trigger a browser download; the object URL is revoked afterwards. The byte-order mark helps
 * spreadsheets read CSV as UTF-8; pass bom = false for formats that must not start with one (NDJSON).
 */
export function downloadText(filename: string, content: string, mime = "text/csv;charset=utf-8", bom = true): void {
  const url = URL.createObjectURL(new Blob(bom ? ["\uFEFF", content] : [content], { type: mime }));
  try {
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
  } finally {
    setTimeout(() => URL.revokeObjectURL(url), 0);
  }
}
