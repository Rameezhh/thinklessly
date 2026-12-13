export type FilterOp = "contains" | "equals" | "startsWith";

export type RowFilter = {
  /** Column key to match, or "any" for every column. */
  field?: string;
  op?: FilterOp;
  caseSensitive?: boolean;
};

function normalize(value: string, caseSensitive: boolean): string {
  return caseSensitive ? value : value.toLowerCase();
}

/** Matches a single cell's text against a filter term. */
export function textMatches(text: string, value: string, filter: RowFilter = {}): boolean {
  const needle = value.trim();
  if (!needle) return true;
  const caseSensitive = filter.caseSensitive ?? false;
  const hay = normalize(String(text ?? ""), caseSensitive);
  const want = normalize(needle, caseSensitive);
  switch (filter.op ?? "contains") {
    case "equals":
      return hay.trim() === want.trim();
    case "startsWith":
      return hay.trimStart().startsWith(want);
    default:
      return hay.includes(want);
  }
}

function valueTexts(value: unknown): string[] {
  if (value === null || value === undefined) return [];
  if (typeof value === "object") {
    if (Array.isArray(value)) return value.flatMap(valueTexts);
    return Object.values(value as Record<string, unknown>).flatMap(valueTexts);
  }
  return [String(value)];
}

/** Matches a row against a filter term in the chosen column (or any). */
export function recordMatches(record: unknown, value: string, filter: RowFilter = {}): boolean {
  if (!value.trim()) return true;
  if (record === null || record === undefined) return false;
  if (typeof record !== "object") return textMatches(String(record), value, filter);

  const target = (filter.field ?? "any").trim().toLowerCase();
  const entries = Object.entries(record as Record<string, unknown>);
  const selected =
    target === "" || target === "any"
      ? entries
      : entries.filter(([key]) => {
          const normalized = key.toLowerCase();
          return normalized === target || normalized.includes(target) || target.includes(normalized);
        });

  return selected.some(([, fieldValue]) =>
    valueTexts(fieldValue).some((text) => textMatches(text, value, filter)),
  );
}

/** Returns only the rows that match; an empty term keeps every row. */
export function filterRows<T>(rows: T[], value: string, filter: RowFilter = {}): T[] {
  if (!value.trim() || rows.length === 0) return rows;
  return rows.filter((row) => recordMatches(row, value, filter));
}