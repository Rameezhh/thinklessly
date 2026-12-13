import { describe, expect, it } from "vitest";
import { parseDefinition } from "@shared/definition";
import { isFetchIntent, type FetchIntent } from "@shared/intent-spec";
import { editDefinition } from "./definition-editor";

function base() {
  return parseDefinition({
    version: 1,
    startUrl: "https://shop.test/orders",
    fields: [],
    steps: [
      { id: "goto", type: "goto", url: "https://shop.test/orders" },
      {
        id: "fetch",
        type: "intent",
        intent: { type: "fetch_data", source: { selectors: [{ kind: "css", value: "#t" }] } },
      },
      { id: "click", type: "click", selectors: [{ kind: "css", value: "#b" }] },
    ],
  });
}

function fetchStep(definition: ReturnType<typeof base>): FetchIntent | undefined {
  const step = definition.steps.find((entry) => entry.id === "fetch");
  if (step?.type !== "intent" || !isFetchIntent(step.intent)) return undefined;
  return step.intent;
}

describe("definition editor (rules)", () => {
  it("switches a fetch intent to all pages", () => {
    const result = editDefinition(base(), "use all pages");
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(fetchStep(result.definition)?.pagination.mode).toBe("until_exhausted");
  });

  it("applies a numeric limit", () => {
    const result = editDefinition(base(), "limit 25");
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(fetchStep(result.definition)?.limit).toBe(25);
  });

  it("removes a step by number", () => {
    const result = editDefinition(base(), "remove step 2");
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.definition.steps.map((step) => step.id)).toEqual(["goto", "click"]);
  });

  it("stores an unrecognized instruction as guidance instead of failing", () => {
    const result = editDefinition(base(), "make it faster");
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.definition.intent).toContain("make it faster");
  });

  it("adds a Find input and filters the data step for 'find X'", () => {
    const definition = parseDefinition({
      version: 1,
      startUrl: "https://shop.test/orders",
      fields: [],
      steps: [
        { id: "goto", type: "goto", url: "https://shop.test/orders" },
        {
          id: "rows",
          type: "extractStructured",
          selectors: [{ kind: "css", value: "#rows" }],
          root: {
            kind: "list",
            key: "rows",
            selector: "tr",
            limit: 100,
            fields: [{ kind: "value", key: "cell", selector: ":scope", attribute: "text" }],
          },
        },
      ],
    });
    const result = editDefinition(
      definition,
      "find Stella Briggs and only show that customer orders from all the pages",
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const findField = result.definition.fields.find((field) => field.key === "find");
    expect(findField?.defaultValue).toBe("Stella Briggs");
    const rowsStep = result.definition.steps.find((step) => step.id === "rows");
    expect(rowsStep?.type === "extractStructured" ? rowsStep.filter?.fieldKey : undefined).toBe("find");
    expect(result.definition.aiReview?.pending).toBe(true);
  });

  it("adds real scroll-to-end steps before the extraction for 'scroll N times'", () => {
    const definition = parseDefinition({
      version: 1,
      startUrl: "https://shop.test/orders",
      fields: [],
      steps: [
        { id: "goto", type: "goto", url: "https://shop.test/orders" },
        {
          id: "rows",
          type: "extractStructured",
          selectors: [{ kind: "css", value: "#rows" }],
          root: {
            kind: "list",
            key: "rows",
            selector: "tr",
            limit: 50,
            fields: [{ kind: "value", key: "cell", selector: ":scope", attribute: "text" }],
          },
        },
      ],
    });
    const result = editDefinition(definition, "scroll to the end 3 times then capture all orders");
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const keys = result.definition.steps.map((step) => (step.type === "press" ? step.key : ""));
    expect(keys.filter((key) => key === "End")).toHaveLength(3);
    const extractIndex = result.definition.steps.findIndex((step) => step.type === "extractStructured");
    const lastScroll = keys.lastIndexOf("End");
    expect(lastScroll).toBeGreaterThanOrEqual(0);
    expect(lastScroll).toBeLessThan(extractIndex);
  });

  it("sets a scroll-until-N-rows loop when a minimum row count is given", () => {
    const definition = parseDefinition({
      version: 1,
      startUrl: "https://shop.test/orders",
      fields: [],
      steps: [
        { id: "goto", type: "goto", url: "https://shop.test/orders" },
        {
          id: "rows",
          type: "extractStructured",
          selectors: [{ kind: "css", value: "#rows" }],
          root: {
            kind: "list",
            key: "rows",
            selector: "tr",
            limit: 50,
            fields: [{ kind: "value", key: "cell", selector: ":scope", attribute: "text" }],
          },
        },
      ],
    });
    const result = editDefinition(definition, "scroll to the end until minimum 120 rows then capture all orders");
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const step = result.definition.steps.find((entry) => entry.type === "extractStructured");
    expect(step?.type === "extractStructured" ? step.pagination?.mode : undefined).toBe("scroll");
    expect(step?.type === "extractStructured" ? step.pagination?.minRows : undefined).toBe(120);
    expect(result.definition.steps.some((entry) => entry.type === "press" && entry.key === "End")).toBe(false);
  });

  it("replaces scroll steps instead of duplicating them on re-edit", () => {
    const base = parseDefinition({
      version: 1,
      startUrl: "https://shop.test/orders",
      fields: [],
      steps: [
        { id: "goto", type: "goto", url: "https://shop.test/orders" },
        {
          id: "rows",
          type: "extractStructured",
          selectors: [{ kind: "css", value: "#rows" }],
          root: {
            kind: "list",
            key: "rows",
            selector: "tr",
            limit: 50,
            fields: [{ kind: "value", key: "cell", selector: ":scope", attribute: "text" }],
          },
        },
      ],
    });
    const once = editDefinition(base, "scroll to the end 3 times");
    expect(once.ok).toBe(true);
    if (!once.ok) return;
    const twice = editDefinition(once.definition, "scroll to the end 3 times");
    expect(twice.ok).toBe(true);
    if (!twice.ok) return;
    const scrolls = twice.definition.steps.filter((step) => step.type === "press" && step.key === "End");
    expect(scrolls).toHaveLength(3);
  });

  it("enables all-pages pagination on a structured list extraction", () => {
    const definition = parseDefinition({
      version: 1,
      startUrl: "https://shop.test/orders",
      fields: [],
      steps: [
        { id: "goto", type: "goto", url: "https://shop.test/orders" },
        {
          id: "rows",
          type: "extractStructured",
          selectors: [{ kind: "css", value: "#rows" }],
          root: {
            kind: "list",
            key: "rows",
            selector: "tr",
            limit: 100,
            fields: [{ kind: "value", key: "cell", selector: ":scope", attribute: "text" }],
          },
        },
      ],
    });
    const result = editDefinition(
      definition,
      "currently its taking order page 1 data but need all the pages data",
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const step = result.definition.steps.find((entry) => entry.id === "rows");
    expect(step?.type === "extractStructured" ? step.pagination?.maxPages : undefined).toBe(50);
  });
});