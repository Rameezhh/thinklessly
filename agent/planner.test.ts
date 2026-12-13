import { describe, expect, it } from "vitest";
import { parseDefinition } from "@shared/definition";
import { analyzePlan } from "./planner";

function definition() {
  return parseDefinition({
    version: 1,
    startUrl: "https://shop.test/orders",
    fields: [],
    steps: [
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

describe("agent planner", () => {
  it("derives select-first, continue, filter and all-pages rules from the prompt", () => {
    const plan = analyzePlan(
      "where the error came select the first till option and then click continue, need all pages",
      definition().steps,
    );
    const text = plan.rules.join(" ");
    expect(text).toMatch(/FIRST option/);
    expect(text).toMatch(/Continue/);
    expect(text).toMatch(/every page/);
    expect(text).toMatch(/rows/);
  });
});