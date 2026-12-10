import { stat } from "node:fs/promises";
import { resolve, sep } from "node:path";
import type { Page } from "playwright";
import { isFetchIntent, type FetchIntent, type IntentSpec } from "@shared/intent-spec";
import { detectTables, columnKey } from "./table-detector";
import { extractTable } from "./extractor";
import { resolveLocator } from "../worker/runner/selectors";
import { settleAfterAction } from "../worker/runner/settle";
import { dedupeRows, filterRows, sortRows, verifyRows, validateSchema } from "./verify";
import type { TableInfo } from "./types";

const ALLOWED_EXTENSIONS = new Set(["pdf", "png", "jpg", "jpeg", "csv", "txt", "json", "xlsx", "docx", "zip"]);
const MAX_UPLOAD_BYTES = 25 * 1024 * 1024;

export type IntentRunResult = {
  status: "SUCCESS" | "FAILED";
  outputs: Record<string, unknown>;
  meta: Record<string, unknown>;
  error?: string;
};

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function chooseTable(page: Page, intent: FetchIntent): Promise<TableInfo | null> {
  const tables = await detectTables(page);
  if (tables.length === 0) return null;
  const wanted = intent.columns.map((column) => column.name.toLowerCase());
  const scored = tables
    .map((table) => {
      const headers = table.headers.map((header) => header.toLowerCase());
      const overlap = wanted.filter((name) => headers.includes(name)).length;
      return { table, overlap };
    })
    .sort((left, right) => right.overlap - left.overlap);
  return scored[0]?.table ?? null;
}

function latestField(intent: FetchIntent, table: TableInfo | null): string | undefined {
  if (intent.sort) return intent.sort.field;
  if (!table) return undefined;
  const dateColumn = table.columns.find((column) => column.type === "date");
  if (dateColumn) return dateColumn.name;
  const named = table.columns.find((column) => /date|time|created|updated/i.test(column.name));
  return named?.name ?? table.columns[table.columns.length - 1]?.name;
}

/** Maps a header name ("Status") to the extracted row key ("status"). */
function toRowField(table: TableInfo | null, field: string): string {
  if (!table) return columnKey(field, 0);
  const wanted = field.normalize("NFKC").replace(/\s+/g, " ").trim().toLowerCase();
  const index = table.headers.findIndex(
    (header) => header.normalize("NFKC").replace(/\s+/g, " ").trim().toLowerCase() === wanted,
  );
  return index >= 0 ? columnKey(table.headers[index] ?? field, index) : columnKey(field, 0);
}

async function runFetch(page: Page, intent: FetchIntent): Promise<IntentRunResult> {
  const outputs: Record<string, unknown> = {};
  const maxPages = intent.pagination.mode === "next_button" ? intent.pagination.max_pages : 1;
  const collected: Array<Record<string, unknown>> = [];
  let pagesVisited = 0;
  let lastNextPath: string | undefined;
  let lastTable: TableInfo | null = null;

  for (let pageIndex = 0; pageIndex < maxPages; pageIndex += 1) {
    const table = await chooseTable(page, intent);
    if (!table) {
      return { status: "FAILED", outputs, meta: { pagesVisited, error: "No table matched the intent source." }, error: "No table found" };
    }
    lastTable = table;
    const extracted = await extractTable(page, table, {}, { limit: intent.limit * Math.max(1, maxPages) });
    if (!extracted.ok || !extracted.rows) {
      return { status: "FAILED", outputs, meta: { pagesVisited }, error: extracted.error ?? "Extraction failed" };
    }
    collected.push(...extracted.rows);
    pagesVisited += 1;

    if (intent.pagination.mode !== "next_button" || pageIndex + 1 >= maxPages) break;
    const nextPath = table.pagination.nextPath;
    if (!nextPath || nextPath === lastNextPath) break;
    lastNextPath = nextPath;
    const next = page.locator(nextPath).first();
    const visible = await next.isVisible().catch(() => false);
    if (!visible) break;
    await next.click({ timeout: 5000 }).catch(() => undefined);
    await settleAfterAction(page, 8000);
  }

  const rowsFound = collected.length;
  const deduped = dedupeRows(collected, []);
  let rows = deduped;
  const filters = intent.filters.map((filter) => ({ ...filter, field: toRowField(lastTable, filter.field) }));
  if (intent.type === "fetch_latest") {
    const field = latestField(intent, lastTable);
    if (field) rows = sortRows(rows, { field: toRowField(lastTable, field), direction: "desc" });
  } else if (intent.sort) {
    rows = sortRows(rows, { field: toRowField(lastTable, intent.sort.field), direction: intent.sort.direction });
  }
  rows = filterRows(rows, filters);
  const rowsAfterFilter = rows.length;
  rows = rows.slice(0, intent.limit);

  const filtersOk = verifyRows(rows, filters);
  if (!filtersOk.ok) {
    return {
      status: "FAILED",
      outputs,
      meta: { rowsFound, rowsAfterFilter, pagesVisited },
      error: `Verification failed: ${filtersOk.error}`,
    };
  }
  const schemaOk = validateSchema(rows, intent.output_schema);
  if (!schemaOk.ok) {
    return {
      status: "FAILED",
      outputs,
      meta: { rowsFound, rowsAfterFilter, pagesVisited },
      error: `Output schema invalid: ${schemaOk.error}`,
    };
  }

  const key = intent.type === "fetch_latest" ? "latest" : intent.type === "fetch_filtered" ? "filtered" : "rows";
  outputs[key] = rows;
  return {
    status: "SUCCESS",
    outputs,
    meta: {
      rowsFound,
      rowsAfterFilter,
      pagesVisited,
      intent: intent.type,
      layerByStep: { source: "rules" },
    },
  };
}

function uploadPathAllowed(fileRef: string): boolean {
  const allowedRoots = [resolve("data/uploads"), resolve("data/artifacts")];
  const target = resolve(fileRef);
  return allowedRoots.some((root) => target === root || target.startsWith(`${root}${sep}`));
}

async function runUpload(page: Page, intent: Extract<IntentSpec, { type: "upload" }>, timeoutMs: number): Promise<IntentRunResult> {
  if (!uploadPathAllowed(intent.fileRef)) {
    return { status: "FAILED", outputs: {}, meta: {}, error: "Upload file must come from platform storage." };
  }
  const info = await stat(intent.fileRef).catch(() => null);
  if (!info?.isFile()) return { status: "FAILED", outputs: {}, meta: {}, error: "Upload file does not exist." };
  if (info.size > MAX_UPLOAD_BYTES) return { status: "FAILED", outputs: {}, meta: {}, error: "Upload file is too large." };
  const extension = intent.fileRef.split(".").pop()?.toLowerCase() ?? "";
  if (!ALLOWED_EXTENSIONS.has(extension)) {
    return { status: "FAILED", outputs: {}, meta: {}, error: `File type .${extension} is not allowed.` };
  }

  const operation = async () => {
    const { locator } = await resolveLocator(page, intent.target, timeoutMs, () => undefined);
    await locator.setInputFiles(intent.fileRef, { timeout: timeoutMs });
    await settleAfterAction(page, timeoutMs);
  };
  try {
    await operation();
    return { status: "SUCCESS", outputs: {}, meta: { uploaded: true } };
  } catch (error) {
    return { status: "FAILED", outputs: {}, meta: {}, error: message(error) };
  }
}

async function runClickFlow(page: Page, intent: Extract<IntentSpec, { type: "click_flow" }>, timeoutMs: number): Promise<IntentRunResult> {
  for (const selector of intent.steps) {
    try {
      const { locator } = await resolveLocator(page, [selector], timeoutMs, () => undefined);
      await locator.click({ timeout: timeoutMs });
      await settleAfterAction(page, timeoutMs);
    } catch (error) {
      return { status: "FAILED", outputs: {}, meta: {}, error: message(error) };
    }
  }
  return { status: "SUCCESS", outputs: {}, meta: { targetState: intent.targetState } };
}

async function runVerify(page: Page, intent: Extract<IntentSpec, { type: "verify" }>, timeoutMs: number): Promise<IntentRunResult> {
  try {
    if (intent.kind === "url") {
      if (!page.url().includes(intent.value)) throw new Error(`URL does not include "${intent.value}"`);
    } else if (intent.kind === "element") {
      if (!intent.selectors) throw new Error("Element verification requires selectors.");
      await resolveLocator(page, intent.selectors, timeoutMs, () => undefined);
    } else {
      if (!intent.selectors) throw new Error("Text verification requires selectors.");
      const { locator } = await resolveLocator(page, intent.selectors, timeoutMs, () => undefined);
      const text = await locator.innerText({ timeout: timeoutMs }).catch(() => "");
      if (!text.includes(intent.value)) throw new Error(`Text does not include "${intent.value}"`);
    }
    return { status: "SUCCESS", outputs: {}, meta: { verified: true } };
  } catch (error) {
    return { status: "FAILED", outputs: {}, meta: {}, error: message(error) };
  }
}

export async function runIntent(
  page: Page,
  intent: IntentSpec,
  options: { timeoutMs?: number } = {},
): Promise<IntentRunResult> {
  const timeoutMs = options.timeoutMs ?? 15000;
  if (isFetchIntent(intent)) return runFetch(page, intent);
  if (intent.type === "upload") return runUpload(page, intent, timeoutMs);
  if (intent.type === "click_flow") return runClickFlow(page, intent, timeoutMs);
  if (intent.type === "verify") return runVerify(page, intent, timeoutMs);
  if (intent.type === "download") {
    if (!intent.allowed) return { status: "FAILED", outputs: {}, meta: {}, error: "Downloads are not allowed for this step." };
    return { status: "FAILED", outputs: {}, meta: {}, error: "Download execution is not enabled." };
  }
  return { status: "FAILED", outputs: {}, meta: {}, error: `Intent "${intent.type}" needs runner credentials.` };
}