import { stat } from "node:fs/promises";
import { resolve, sep } from "node:path";
import type { Page } from "playwright";
import type { ApiMatch } from "@shared/definition";
import { findBestArray, shapeApiBody } from "@shared/api-extract";
import { buildFields } from "@shared/api-fields";
import type { DomSnapshot } from "@shared/api-match";
import { isFetchIntent, type FetchIntent, type IntentSpec } from "@shared/intent-spec";
import { detectTables, columnKey } from "./table-detector";
import { extractTable } from "./extractor";
import { resolveLocator } from "../worker/runner/selectors";
import { settleAfterAction } from "../worker/runner/settle";
import { dedupeRows, filterRows, sortRows, verifyRows, validateSchema } from "./verify";
import type { NetworkCollector } from "../worker/network/collector";
import type { TableInfo } from "./types";

/** Safety cap when paginating "until exhausted". */
const MAX_ALL_PAGES = 100;

export type IntentRunContext = {
  timeoutMs?: number;
  /** Resolves a run-time input field to its value (from @shared/definition fields). */
  resolveField?: (key: string) => { value: string; secret: boolean };
  /** Passive network log so an API response can be read without replaying it. */
  network?: NetworkCollector;
  networkCursor?: number;
  log?: (level: "info" | "warn" | "error", message: string) => void | Promise<void>;
};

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

function intentApiMatch(intent: FetchIntent): ApiMatch | null {
  if (!intent.api) return null;
  return {
    method: intent.api.method.toUpperCase(),
    pathname: intent.api.pathname,
    origin: intent.api.origin,
    query: intent.api.query ?? {},
  };
}

/** Reads a list of rows straight out of a JSON response body. */
function rowsFromApi(body: unknown, limit: number): Array<Record<string, unknown>> | null {
  const items = findBestArray(body, [])?.value;
  if (!items || items.length === 0) return null;
  const fields = buildFields(items, { headers: [], rows: [] } as unknown as DomSnapshot);
  const shaped = shapeApiBody(body, {
    shape: "list",
    path: [],
    fields,
    keySource: "response",
    flatten: true,
    dropEmpty: true,
    limit,
  });
  return Array.isArray(shaped) ? (shaped as Array<Record<string, unknown>>) : null;
}

/** Types each bound run-time value into its control and submits the search. */
async function applyInputBindings(page: Page, intent: FetchIntent, ctx: IntentRunContext): Promise<void> {
  const timeoutMs = ctx.timeoutMs ?? 15000;
  for (const binding of intent.input_bindings) {
    const value = ctx.resolveField?.(binding.field).value ?? "";
    const { locator } = await resolveLocator(page, binding.selectors, timeoutMs, () => undefined);
    await locator.fill(value, { timeout: timeoutMs });
    if (binding.submit.length > 0) {
      const { locator: submit } = await resolveLocator(page, binding.submit, timeoutMs, () => undefined);
      await submit.click({ timeout: timeoutMs });
    } else {
      await locator.press("Enter", { timeout: timeoutMs }).catch(() => undefined);
    }
    await settleAfterAction(page, timeoutMs);
  }
}

async function runFetch(page: Page, intent: FetchIntent, ctx: IntentRunContext): Promise<IntentRunResult> {
  const outputs: Record<string, unknown> = {};
  const exhaustive = intent.pagination.mode === "until_exhausted";
  const wantsPaging = exhaustive || intent.pagination.mode === "next_button";
  const maxPages = exhaustive ? MAX_ALL_PAGES : intent.pagination.mode === "next_button" ? intent.pagination.max_pages : 1;
  const collected: Array<Record<string, unknown>> = [];
  let pagesVisited = 0;
  let lastNextPath: string | undefined;
  let lastTable: TableInfo | null = null;

  if (intent.input_bindings.length > 0) {
    try {
      await applyInputBindings(page, intent, ctx);
    } catch (error) {
      return { status: "FAILED", outputs, meta: { pagesVisited }, error: `Could not submit the search: ${message(error)}` };
    }
  }

  const apiMatch = intentApiMatch(intent);

  for (let pageIndex = 0; pageIndex < maxPages; pageIndex += 1) {
    if (pageIndex > 0 && lastTable?.pagination.nextPath) {
      const nextPath = lastTable.pagination.nextPath;
      if (nextPath === lastNextPath) break;
      lastNextPath = nextPath;
      const next = page.locator(nextPath).first();
      const visible = await next.isVisible().catch(() => false);
      if (!visible) break;
      await next.click({ timeout: 5000 }).catch(() => undefined);
      await settleAfterAction(page, 8000);
    }

    const before = collected.length;
    let rows: Array<Record<string, unknown>> | null = null;

    if (apiMatch && ctx.network) {
      const since = pageIndex === 0 ? ctx.networkCursor ?? Date.now() - 15000 : Date.now() - 15000;
      const entry = await ctx.network.waitForApiMatch(apiMatch, since, Math.min(ctx.timeoutMs ?? 15000, 10000));
      if (entry?.body !== undefined) rows = rowsFromApi(entry.body, intent.limit * Math.max(1, maxPages));
      if (rows) await ctx.log?.("info", `Intent read API ${apiMatch.method} ${apiMatch.pathname} (${rows.length} row(s))`);
    }

    if (!rows) {
      const table = await chooseTable(page, intent);
      if (!table) {
        if (pagesVisited === 0) {
          return { status: "FAILED", outputs, meta: { pagesVisited }, error: "No table matched the intent source." };
        }
        break;
      }
      lastTable = table;
      const extracted = await extractTable(page, table, {}, { limit: intent.limit * Math.max(1, maxPages) });
      if (!extracted.ok || !extracted.rows) {
        if (pagesVisited === 0) {
          return { status: "FAILED", outputs, meta: { pagesVisited }, error: extracted.error ?? "Extraction failed" };
        }
        break;
      }
      rows = extracted.rows;
    }

    collected.push(...rows);
    pagesVisited += 1;
    if (!wantsPaging) break;
    // Stop "until exhausted" once a page adds nothing new (last page reached).
    if (exhaustive && pageIndex > 0 && collected.length === before) break;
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
  options: IntentRunContext = {},
): Promise<IntentRunResult> {
  const timeoutMs = options.timeoutMs ?? 15000;
  const ctx: IntentRunContext = { ...options, timeoutMs };
  if (isFetchIntent(intent)) return runFetch(page, intent, ctx);
  if (intent.type === "upload") return runUpload(page, intent, timeoutMs);
  if (intent.type === "click_flow") return runClickFlow(page, intent, timeoutMs);
  if (intent.type === "verify") return runVerify(page, intent, timeoutMs);
  if (intent.type === "download") {
    if (!intent.allowed) return { status: "FAILED", outputs: {}, meta: {}, error: "Downloads are not allowed for this step." };
    return { status: "FAILED", outputs: {}, meta: {}, error: "Download execution is not enabled." };
  }
  return { status: "FAILED", outputs: {}, meta: {}, error: `Intent "${intent.type}" needs runner credentials.` };
}