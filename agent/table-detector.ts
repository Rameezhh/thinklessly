import type { Page } from "playwright";
import type { ExtractField } from "@shared/definition";
import type { TableInfo } from "./types";
import { prunePage } from "./page-pruner";

export async function detectTables(page: Page): Promise<TableInfo[]> {
  return (await prunePage(page)).tables;
}

export function columnKey(header: string, index: number): string {
  const slug = header
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 40);
  return /^[a-z]/.test(slug) ? slug : `column_${index + 1}`;
}

/** Turns detected table metadata into a reusable structured-extraction plan. */
export function tableToExtractField(table: TableInfo, limit = 500): ExtractField {
  const used = new Set<string>();
  const fields = table.headers.map((header, index) => {
    let key = columnKey(header, index);
    let suffix = 2;
    while (used.has(key)) {
      key = `${columnKey(header, index)}_${suffix}`;
      suffix += 1;
    }
    used.add(key);
    return {
      kind: "value" as const,
      key,
      selector: `:scope > td:nth-child(${index + 1}), :scope > th:nth-child(${index + 1})`,
      attribute: "text",
      header: header || undefined,
      column: index,
    };
  });

  return {
    kind: "list",
    key: "rows",
    selector: table.bodySelector,
    limit,
    fields,
  };
}