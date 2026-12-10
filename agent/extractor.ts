import type { Page } from "playwright";
import { extractStructured } from "../worker/runner/structured";
import { settleAfterAction } from "../worker/runner/settle";
import { tableToExtractField } from "./table-detector";
import { validateSchema, type VerifyResult } from "./verify";
import type { TableInfo } from "./types";

export type ExtractResult = {
  ok: boolean;
  rows?: Array<Record<string, unknown>>;
  error?: string;
  schema?: VerifyResult;
};

/**
 * Extracts a detected table and validates it against the requested output
 * schema. One retry re-reads after the DOM settles; the LLM is never involved.
 */
export async function extractTable(
  page: Page,
  table: TableInfo,
  schema: Record<string, unknown>,
  options: { limit?: number; retries?: number; timeoutMs?: number } = {},
): Promise<ExtractResult> {
  const retries = options.retries ?? 1;
  const root = tableToExtractField(table, options.limit ?? 500);
  let lastError = "Extraction returned no rows.";

  for (let attempt = 0; attempt <= retries; attempt += 1) {
    try {
      const container = page.locator(table.path).first();
      const value = await extractStructured(container, root, { maxItems: options.limit ?? 2000 });
      if (!Array.isArray(value)) {
        lastError = "Extraction did not return a list.";
      } else {
        const schemaResult = validateSchema(value, schema);
        if (schemaResult.ok) return { ok: true, rows: value as Array<Record<string, unknown>>, schema: schemaResult };
        lastError = schemaResult.error ?? "Output schema validation failed.";
      }
    } catch (error) {
      lastError = error instanceof Error ? error.message : String(error);
    }
    if (attempt < retries) await settleAfterAction(page, options.timeoutMs ?? 5000);
  }

  return { ok: false, error: lastError };
}