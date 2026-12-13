import { describe, expect, it } from "vitest";
import { inferIntentRules } from "./intent-infer";
import type { PruneResult } from "./types";

const PRUNE: PruneResult = {
  url: "https://shop.test/orders",
  title: "Orders",
  estimatedTokens: 30,
  elements: [],
  tables: [
    {
      path: "#orders",
      bodySelector: "tbody tr",
      headers: ["Order", "Status", "Date"],
      columns: [
        { name: "Order", type: "string" },
        { name: "Status", type: "status" },
        { name: "Date", type: "date" },
      ],
      sampleRows: [
        ["#1", "Fulfilled", "2026-11-05"],
        ["#2", "fulfilled", "2026-11-03"],
        ["#3", "Completed", "2026-10-30"],
      ],
      rowCount: 3,
      sortableHeaders: ["Date"],
      filterControls: ["Status"],
      pagination: { mode: "next_button", nextPath: "#next" },
    },
  ],
};

describe("intent inference (rules)", () => {
  it("builds a filtered fetch intent and surfaces matched values", () => {
    const result = inferIntentRules("get all fulfilled orders from last week, max 20", PRUNE);
    expect(result).not.toBeNull();
    if (!result) return;
    expect(result.intent.type).toBe("fetch_filtered");
    if (result.intent.type !== "fetch_filtered") return;
    expect(result.intent.filters[0]).toMatchObject({ field: "Status", op: "equals", value: "fulfilled" });
    expect(result.intent.limit).toBe(20);
    expect(result.matchedValues.Status).toEqual(["Fulfilled"]);
    expect(result.summary).toContain("Status");
  });

  it("builds a fetch_latest intent sorted newest first", () => {
    const result = inferIntentRules("latest 5 orders", PRUNE);
    expect(result?.intent.type).toBe("fetch_latest");
    if (result?.intent.type !== "fetch_latest") return;
    expect(result.intent.limit).toBe(5);
    expect(result.intent.sort).toEqual({ field: "Date", direction: "desc" });
  });

  it("defaults to a plain fetch when nothing specific is asked", () => {
    expect(inferIntentRules("get the orders", PRUNE)?.intent.type).toBe("fetch_data");
  });

  it("returns null without a table", () => {
    expect(inferIntentRules("get orders", { ...PRUNE, tables: [] })).toBeNull();
  });

  it("binds a search field and walks every page when all results are requested", () => {
    const prune: PruneResult = {
      ...PRUNE,
      elements: [
        {
          index: 1,
          path: "#q",
          tag: "input",
          role: "textbox",
          name: "Search",
          text: "",
          type: "search",
          disabled: false,
        },
      ],
    };
    const result = inferIntentRules(
      "take ALL search results on every page for whatever I type in search",
      prune,
      { network: [] },
    );
    expect(result).not.toBeNull();
    if (!result || result.intent.type !== "fetch_data") return;
    expect(result.intent.input_bindings[0]).toMatchObject({ field: "search_term" });
    expect(result.intent.pagination.mode).toBe("until_exhausted");
    expect(result.field?.key).toBe("search_term");
  });

  it("prefers a captured API endpoint when a large list response exists", () => {
    const body = {
      data: { products: Array.from({ length: 5 }, (_, index) => ({ id: index, title: `p${index}` })) },
    };
    const result = inferIntentRules("get the orders", PRUNE, {
      network: [{ method: "GET", url: "https://shop.test/api/orders?page=1", status: 200, body }],
    });
    expect(result?.intent.type).toBe("fetch_data");
    if (result?.intent.type !== "fetch_data") return;
    expect(result.intent.api).toMatchObject({ method: "GET", pathname: "/api/orders" });
  });
});