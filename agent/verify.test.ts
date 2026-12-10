import { describe, expect, it } from "vitest";
import {
  dedupeRows,
  filterRows,
  matchesFilter,
  sortRows,
  validateSchema,
  verifyRows,
} from "./verify";

describe("intent verification", () => {
  it("matches status values case-insensitively and by number", () => {
    expect(matchesFilter("Fulfilled", { field: "status", op: "equals", value: "fulfilled" })).toBe(true);
    expect(matchesFilter("Completed", { field: "status", op: "equals", value: "fulfilled" })).toBe(false);
    expect(matchesFilter("$1,200.00", { field: "total", op: "equals", value: 1200 })).toBe(true);
  });

  it("compares mixed date formats", () => {
    expect(matchesFilter("2026-11-05", { field: "date", op: "gt", value: "2026-11-01" })).toBe(true);
    expect(matchesFilter("11/05/2026", { field: "date", op: "gt", value: "2026-11-01" })).toBe(true);
    expect(matchesFilter("2026-10-01", { field: "date", op: "gt", value: "2026-11-01" })).toBe(false);
  });

  it("supports between, in and regex", () => {
    expect(matchesFilter(15, { field: "n", op: "between", value: [10, 20] })).toBe(true);
    expect(matchesFilter("paid", { field: "s", op: "in", value: ["paid", "open"] })).toBe(true);
    expect(matchesFilter("ORD-123", { field: "id", op: "regex", value: "^ORD-" })).toBe(true);
  });

  it("filters and verifies rows, catching a wrong row", () => {
    const rows = [
      { status: "fulfilled", total: 10 },
      { status: "pending", total: 20 },
    ];
    const filters = [{ field: "status", op: "equals" as const, value: "fulfilled" }];
    expect(filterRows(rows, filters)).toHaveLength(1);
    const bad = verifyRows(rows, filters);
    expect(bad.ok).toBe(false);
    expect(bad.badIndexes).toEqual([1]);
  });

  it("sorts dates newest first and dedupes", () => {
    const rows = [
      { date: "2026-01-01", id: "1" },
      { date: "2026-11-01", id: "2" },
      { date: "2026-11-01", id: "2" },
    ];
    const sorted = sortRows(rows, { field: "date", direction: "desc" });
    expect(sorted[0]?.date).toBe("2026-11-01");
    expect(dedupeRows(rows, [])).toHaveLength(2);
  });

  it("validates the output schema", () => {
    const schema = {
      type: "array",
      items: {
        type: "object",
        required: ["id"],
        properties: { id: { type: "string" } },
      },
    };
    expect(validateSchema([{ id: "a" }], schema).ok).toBe(true);
    expect(validateSchema([{ id: 1 }], schema).ok).toBe(false);
  });
});