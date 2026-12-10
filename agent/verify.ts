import type { IntentFilter, IntentSort } from "@shared/intent-spec";

export function normalizeText(value: unknown): string {
  return String(value ?? "")
    .normalize("NFKC")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

function parseDate(value: unknown): number | null {
  const text = String(value ?? "").trim();
  if (!text) return null;
  const iso = Date.parse(text);
  if (Number.isFinite(iso)) return iso;
  const mdy = /^(\d{1,2})\/(\d{1,2})\/(\d{2,4})$/.exec(text);
  if (mdy) {
    const year = Number(mdy[3].length === 2 ? `20${mdy[3]}` : mdy[3]);
    return Date.UTC(year, Number(mdy[1]) - 1, Number(mdy[2]));
  }
  return null;
}

function numeric(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  const cleaned = String(value ?? "").replace(/[$€£,\s]/g, "");
  if (!/^-?\d+(\.\d+)?$/.test(cleaned)) return null;
  const parsed = Number(cleaned);
  return Number.isFinite(parsed) ? parsed : null;
}

export function valuesEqual(actual: unknown, expected: unknown): boolean {
  if (typeof expected === "boolean") return String(actual).toLowerCase() === String(expected);
  const left = numeric(actual);
  const right = numeric(expected);
  if (left !== null && right !== null && /^-?[\d.,$€£\s]+$/.test(String(actual).trim())) {
    return left === right;
  }
  return normalizeText(actual) === normalizeText(expected);
}

/** Deterministic filter check used by intent verification. */
export function matchesFilter(actual: unknown, filter: IntentFilter): boolean {
  switch (filter.op) {
    case "equals":
      return valuesEqual(actual, filter.value);
    case "not_equals":
      return !valuesEqual(actual, filter.value);
    case "contains":
      return normalizeText(actual).includes(normalizeText(filter.value));
    case "gt":
    case "lt":
    case "between": {
      const left = numeric(actual) ?? parseDate(actual);
      if (left === null) return false;
      if (filter.op === "between") {
        if (!Array.isArray(filter.value) || filter.value.length !== 2) return false;
        const low = numeric(filter.value[0]) ?? parseDate(filter.value[0]);
        const high = numeric(filter.value[1]) ?? parseDate(filter.value[1]);
        return low !== null && high !== null && left >= low && left <= high;
      }
      const right = numeric(filter.value) ?? parseDate(filter.value);
      if (right === null) return false;
      return filter.op === "gt" ? left > right : left < right;
    }
    case "in":
      return Array.isArray(filter.value) && filter.value.some((entry) => valuesEqual(actual, entry));
    case "regex": {
      try {
        return new RegExp(String(filter.value), "i").test(String(actual ?? ""));
      } catch {
        return false;
      }
    }
    default:
      return false;
  }
}

export function filterRows(rows: Array<Record<string, unknown>>, filters: IntentFilter[]): Array<Record<string, unknown>> {
  if (filters.length === 0) return rows;
  return rows.filter((row) => filters.every((filter) => matchesFilter(row[filter.field], filter)));
}

export function sortRows(rows: Array<Record<string, unknown>>, sort: IntentSort | undefined): Array<Record<string, unknown>> {
  if (!sort) return rows;
  const direction = sort.direction === "asc" ? 1 : -1;
  return [...rows].sort((left, right) => {
    const a = left[sort.field];
    const b = right[sort.field];
    const dateA = parseDate(a);
    const dateB = parseDate(b);
    if (dateA !== null && dateB !== null) return (dateA - dateB) * direction;
    const numA = numeric(a);
    const numB = numeric(b);
    if (numA !== null && numB !== null) return (numA - numB) * direction;
    return normalizeText(a).localeCompare(normalizeText(b)) * direction;
  });
}

export function dedupeRows(rows: Array<Record<string, unknown>>, keyFields: string[]): Array<Record<string, unknown>> {
  const seen = new Set<string>();
  const output: Array<Record<string, unknown>> = [];
  for (const row of rows) {
    const key = keyFields.length
      ? keyFields.map((field) => normalizeText(row[field])).join("|")
      : JSON.stringify(row);
    if (seen.has(key)) continue;
    seen.add(key);
    output.push(row);
  }
  return output;
}

export type VerifyResult = { ok: boolean; error?: string; badIndexes?: number[] };

/** Every returned row must satisfy every filter; otherwise the run is wrong. */
export function verifyRows(rows: Array<Record<string, unknown>>, filters: IntentFilter[]): VerifyResult {
  if (filters.length === 0) return { ok: true };
  const badIndexes: number[] = [];
  rows.forEach((row, index) => {
    const ok = filters.every((filter) => matchesFilter(row[filter.field], filter));
    if (!ok) badIndexes.push(index);
  });
  if (badIndexes.length > 0) {
    return { ok: false, error: `${badIndexes.length} row(s) did not satisfy the filter`, badIndexes: badIndexes.slice(0, 10) };
  }
  return { ok: true };
}

function validateValue(value: unknown, schema: Record<string, unknown>, path: string): string | null {
  const type = schema.type as string | undefined;
  if (type === "array") {
    if (!Array.isArray(value)) return `${path} must be an array`;
    const items = schema.items as Record<string, unknown> | undefined;
    if (items) {
      for (let index = 0; index < Math.min(value.length, 50); index += 1) {
        const issue = validateValue(value[index], items, `${path}[${index}]`);
        if (issue) return issue;
      }
    }
    return null;
  }
  if (type === "object") {
    if (!value || typeof value !== "object" || Array.isArray(value)) return `${path} must be an object`;
    const record = value as Record<string, unknown>;
    const required = (schema.required as string[] | undefined) ?? [];
    for (const key of required) {
      if (!(key in record)) return `${path}.${key} is required`;
    }
    const properties = (schema.properties as Record<string, Record<string, unknown>> | undefined) ?? {};
    for (const [key, child] of Object.entries(properties)) {
      if (!(key in record)) continue;
      const issue = validateValue(record[key], child, `${path}.${key}`);
      if (issue) return issue;
    }
    return null;
  }
  if (type === "string" && typeof value !== "string") return `${path} must be a string`;
  if (type === "number" && typeof value !== "number") return `${path} must be a number`;
  if (type === "boolean" && typeof value !== "boolean") return `${path} must be a boolean`;
  if (Array.isArray(schema.enum) && !schema.enum.includes(value)) return `${path} must be one of the allowed values`;
  return null;
}

/** Minimal JSON-schema check for intent output shapes (no external dependency). */
export function validateSchema(value: unknown, schema: Record<string, unknown>): VerifyResult {
  if (!schema || Object.keys(schema).length === 0) return { ok: true };
  const issue = validateValue(value, schema, "output");
  return issue ? { ok: false, error: issue } : { ok: true };
}

export function verifyStatus(rows: Array<Record<string, unknown>>, field: string, expected: string): VerifyResult {
  const bad = rows.filter((row) => !valuesEqual(row[field], expected));
  return bad.length === 0
    ? { ok: true }
    : { ok: false, error: `${bad.length} row(s) did not match ${field}=${expected}` };
}