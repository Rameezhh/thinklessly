import { z } from "zod";
import { parseDefinition, selectorsSchema, type AutomationDefinition, type Step } from "@shared/definition";

/**
 * A model-authored, whitelisted edit to an automation definition. The model may
 * only express intent through these operations; the resulting definition is
 * always re-validated, so a bad program can never corrupt an automation.
 */
const positionSchema = z.discriminatedUnion("mode", [
  z.object({ mode: z.literal("start") }),
  z.object({ mode: z.literal("end") }),
  z.object({ mode: z.literal("before"), stepId: z.string().min(1) }),
  z.object({ mode: z.literal("after"), stepId: z.string().min(1) }),
  z.object({ mode: z.literal("index"), index: z.number().int().min(0).max(1000) }),
]);

export const editOpSchema = z.discriminatedUnion("op", [
  z.object({
    op: z.literal("add_step"),
    position: positionSchema.default({ mode: "end" }),
    step: z.record(z.string(), z.unknown()),
  }),
  z.object({ op: z.literal("remove_step"), stepId: z.string().min(1) }),
  z.object({ op: z.literal("set_enabled"), stepId: z.string().min(1), enabled: z.boolean() }),
  z.object({
    op: z.literal("set_criticality"),
    stepId: z.string().min(1),
    criticality: z.enum(["required", "preferred", "optional"]),
  }),
  z.object({ op: z.literal("set_selectors"), stepId: z.string().min(1), selectors: selectorsSchema }),
  z.object({ op: z.literal("update_step"), stepId: z.string().min(1), patch: z.record(z.string(), z.unknown()) }),
  z.object({
    op: z.literal("set_pagination"),
    stepId: z.string().min(1),
    mode: z.enum(["next_button", "scroll", "load_more"]),
    minRows: z.number().int().min(1).max(100000).optional(),
    maxPages: z.number().int().min(1).max(200).optional(),
    maxIterations: z.number().int().min(1).max(1000).optional(),
    stopWhenNoGrowth: z.number().int().min(1).max(20).optional(),
  }),
  z.object({ op: z.literal("reorder"), stepIds: z.array(z.string().min(1)).min(1).max(300) }),
  z.object({ op: z.literal("set_objective"), text: z.string().min(1).max(4000) }),
]);

export type EditOp = z.infer<typeof editOpSchema>;

export const editProgramSchema = z.object({
  summary: z.string().max(300).optional(),
  ops: z.array(editOpSchema).min(1).max(50),
});
export type EditProgram = z.infer<typeof editProgramSchema>;

function uniqueId(steps: Step[], type: string): string {
  const base = `ai-${type}`.slice(0, 60);
  let candidate = base;
  let suffix = 2;
  const ids = new Set(steps.map((step) => step.id));
  while (ids.has(candidate)) {
    candidate = `${base}-${suffix}`;
    suffix += 1;
  }
  return candidate;
}

function positionIndex(steps: Step[], position: z.infer<typeof positionSchema>): number {
  switch (position.mode) {
    case "start":
      return 0;
    case "end":
      return steps.length;
    case "index":
      return Math.min(position.index, steps.length);
    case "before": {
      const index = steps.findIndex((step) => step.id === position.stepId);
      return index < 0 ? steps.length : index;
    }
    case "after": {
      const index = steps.findIndex((step) => step.id === position.stepId);
      return index < 0 ? steps.length : index + 1;
    }
  }
}

/** Applies a whitelisted edit program and returns a re-validated definition. */
export function applyEditProgram(definition: AutomationDefinition, program: EditProgram): AutomationDefinition {
  let steps: Step[] = [...definition.steps];
  let intent = definition.intent;

  for (const op of program.ops) {
    switch (op.op) {
      case "add_step": {
        const step: Record<string, unknown> = { ...op.step };
        const type = typeof step.type === "string" ? step.type : "step";
        if (typeof step.id !== "string" || step.id.length === 0 || steps.some((entry) => entry.id === step.id)) {
          step.id = uniqueId(steps, type);
        }
        steps.splice(positionIndex(steps, op.position), 0, step as unknown as Step);
        break;
      }
      case "remove_step":
        steps = steps.filter((step) => step.id !== op.stepId);
        break;
      case "set_enabled":
        steps = steps.map((step) => (step.id === op.stepId ? { ...step, enabled: op.enabled } : step));
        break;
      case "set_criticality":
        steps = steps.map((step) => (step.id === op.stepId ? { ...step, criticality: op.criticality } : step));
        break;
      case "set_selectors":
        steps = steps.map((step) =>
          step.id === op.stepId && "selectors" in step ? { ...step, selectors: op.selectors } : step,
        );
        break;
      case "update_step":
        steps = steps.map((step) => (step.id === op.stepId ? ({ ...step, ...op.patch } as Step) : step));
        break;
      case "set_pagination":
        steps = steps.map((step) => {
          if (step.id !== op.stepId || step.type !== "extractStructured") return step;
          const existing = step.pagination ?? {};
          const pagination = {
            ...existing,
            mode: op.mode,
            ...(op.minRows !== undefined ? { minRows: op.minRows } : {}),
            ...(op.maxPages !== undefined ? { maxPages: op.maxPages } : {}),
            ...(op.maxIterations !== undefined ? { maxIterations: op.maxIterations } : {}),
            ...(op.stopWhenNoGrowth !== undefined ? { stopWhenNoGrowth: op.stopWhenNoGrowth } : {}),
          };
          return { ...step, pagination } as Step;
        });
        break;
      case "reorder": {
        const byId = new Map(steps.map((step) => [step.id, step]));
        const order = op.stepIds.filter((id) => byId.has(id));
        const isFull = order.length === steps.length && new Set(order).size === order.length;
        if (isFull) steps = order.map((id) => byId.get(id) as Step);
        break;
      }
      case "set_objective":
        intent = op.text;
        break;
    }
  }

  return parseDefinition({ ...definition, steps, intent });
}
