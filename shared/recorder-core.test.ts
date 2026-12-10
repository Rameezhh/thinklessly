import { describe, expect, it } from "vitest";
import { RecorderCore, type RecorderEvent } from "./recorder-core";

function fill(identity: string, selector: string, value: string): RecorderEvent {
  return {
    kind: "fill",
    element: {
      selectors: [{ kind: "css", value: selector }],
      name: "Code",
      tag: "input",
      inputType: "tel",
      fieldKey: "code",
      identity,
    },
    value,
    secret: false,
  };
}

describe("RecorderCore one-time-code boxes", () => {
  it("keeps a separate fill step for every box with a distinct identity", () => {
    const core = new RecorderCore();
    core.handleEvent(fill("t1:input||d:0", "input:nth-of-type(1)", "1"));
    core.handleEvent(fill("t2:input||d:1", "input:nth-of-type(2)", "2"));
    core.handleEvent(fill("t3:input||d:2", "input:nth-of-type(3)", "3"));
    core.handleEvent(fill("t4:input||d:3", "input:nth-of-type(4)", "4"));

    expect(core.steps).toHaveLength(4);
    expect(core.steps.map((step) => (step.type === "fill" ? step.value : null))).toEqual([
      { mode: "literal", text: "1" },
      { mode: "literal", text: "2" },
      { mode: "literal", text: "3" },
      { mode: "literal", text: "4" },
    ]);
  });

  it("still merges edits to the same box", () => {
    const core = new RecorderCore();
    core.handleEvent(fill("t1:input||d:0", "input:nth-of-type(1)", "1"));
    core.handleEvent(fill("t1:input||d:0", "input:nth-of-type(1)", "12"));

    expect(core.steps).toHaveLength(1);
    expect(core.steps[0]).toMatchObject({
      type: "fill",
      value: { mode: "literal", text: "12" },
    });
  });
});
