import { describe, expect, it } from "vitest";
import { parseDefinition } from "@shared/definition";
import { applyEditProgram, editProgramSchema } from "./edit-ops";

function base() {
  return parseDefinition({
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
}

describe("applyEditProgram", () => {
  it("adds a new step at a position with a generated unique id", () => {
    const program = editProgramSchema.parse({
      ops: [{ op: "add_step", position: { mode: "after", stepId: "goto" }, step: { type: "press", key: "End" } }],
    });
    const next = applyEditProgram(base(), program);
    expect(next.steps).toHaveLength(3);
    expect(next.steps[1].type).toBe("press");
    expect(next.steps[1].id).toMatch(/^ai-/);
  });

  it("turns an extraction into a scroll-until-N-rows loop", () => {
    const program = editProgramSchema.parse({
      ops: [{ op: "set_pagination", stepId: "rows", mode: "scroll", minRows: 120 }],
    });
    const next = applyEditProgram(base(), program);
    const step = next.steps.find((entry) => entry.type === "extractStructured");
    expect(step?.type === "extractStructured" ? step.pagination?.mode : undefined).toBe("scroll");
    expect(step?.type === "extractStructured" ? step.pagination?.minRows : undefined).toBe(120);
  });

  it("disables and removes steps", () => {
    const program = editProgramSchema.parse({
      ops: [
        { op: "set_enabled", stepId: "goto", enabled: false },
        { op: "remove_step", stepId: "rows" },
      ],
    });
    const next = applyEditProgram(base(), program);
    expect(next.steps.find((step) => step.id === "goto")?.enabled).toBe(false);
    expect(next.steps.some((step) => step.id === "rows")).toBe(false);
  });

  it("updates the objective", () => {
    const program = editProgramSchema.parse({ ops: [{ op: "set_objective", text: "collect every order" }] });
    expect(applyEditProgram(base(), program).intent).toBe("collect every order");
  });

  it("rejects an invalid resulting definition", () => {
    const program = editProgramSchema.parse({
      ops: [{ op: "add_step", position: { mode: "end" }, step: { type: "not_a_step" } }],
    });
    expect(() => applyEditProgram(base(), program)).toThrow();
  });

  it("rejects an empty ops array", () => {
    expect(editProgramSchema.safeParse({ ops: [] }).success).toBe(false);
  });
});
