import { describe, expect, it } from "vitest";
import { filterRows, recordMatches } from "./filter";

const rows = [
  { invoice: "INV-1", customer: "Stella Briggs" },
  { invoice: "INV-2", customer: "John Doe" },
  { invoice: "INV-3", customer: "stella cooper" },
];

describe("extraction filter", () => {
  it("matches any column case-insensitively", () => {
    expect(filterRows(rows, "stella")).toHaveLength(2);
  });

  it("can target a specific column", () => {
    expect(filterRows(rows, "INV-2", { field: "invoice" })).toHaveLength(1);
  });

  it("keeps every row for an empty term", () => {
    expect(filterRows(rows, "")).toHaveLength(3);
  });

  it("handles nulls and nested objects", () => {
    expect(recordMatches({ a: null, b: { c: "Hello World" } }, "hello world")).toBe(true);
    expect(recordMatches(null, "x")).toBe(false);
  });
});