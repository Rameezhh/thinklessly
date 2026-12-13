import { describe, expect, it } from "vitest";
import { parseDefinition } from "@shared/definition";
import type { RunTrace } from "@shared/trace";
import { distillFromRun } from "./distiller";

function base() {
  return parseDefinition({
    version: 1,
    startUrl: "https://shop.test/orders",
    fields: [],
    steps: [
      { id: "goto", type: "goto", url: "https://shop.test/orders" },
      { id: "orders", type: "click", selectors: [{ kind: "text", value: "Orders" }] },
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
}

describe("distillFromRun", () => {
  it("folds a healed selector into the step as the first choice", () => {
    const trace: RunTrace = {
      steps: [
        { stepId: "goto", type: "goto", status: "ok" },
        { stepId: "orders", type: "click", status: "ok", healed: { selector: "#nav-orders", layer: "llm" } },
        { stepId: "rows", type: "extractStructured", status: "ok", producedOutput: true },
      ],
    };
    const result = distillFromRun(base(), trace);
    expect(result).not.toBeNull();
    const orders = result?.definition.steps.find((step) => step.id === "orders");
    expect(orders?.type === "click" ? orders.selectors[0].value : undefined).toBe("#nav-orders");
  });

  it("disables an ineffective step but keeps the extraction", () => {
    const trace: RunTrace = {
      steps: [
        { stepId: "goto", type: "goto", status: "ok" },
        { stepId: "orders", type: "click", status: "skipped" },
        { stepId: "rows", type: "extractStructured", status: "ok", producedOutput: true },
      ],
    };
    const result = distillFromRun(base(), trace);
    expect(result).not.toBeNull();
    expect(result?.definition.steps.find((step) => step.id === "orders")?.enabled).toBe(false);
    expect(result?.definition.steps.find((step) => step.id === "rows")?.enabled).toBe(true);
  });

  it("adds a learned click for AI actions the pilot needed", () => {
    const trace: RunTrace = {
      steps: [
        { stepId: "goto", type: "goto", status: "ok" },
        { stepId: "orders", type: "click", status: "ok", aiActions: [{ action: "click", name: "Continue", path: "#continue" }] },
        { stepId: "rows", type: "extractStructured", status: "ok", producedOutput: true },
      ],
    };
    const result = distillFromRun(base(), trace);
    const learned = result?.definition.steps.find((step) => step.id.startsWith("learned-"));
    expect(learned?.type).toBe("click");
  });

  it("returns null when nothing changed", () => {
    const trace: RunTrace = {
      steps: [
        { stepId: "goto", type: "goto", status: "ok" },
        { stepId: "orders", type: "click", status: "ok" },
        { stepId: "rows", type: "extractStructured", status: "ok", producedOutput: true },
      ],
    };
    expect(distillFromRun(base(), trace)).toBeNull();
  });
});
