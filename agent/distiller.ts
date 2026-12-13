import { parseDefinition, stepCriticality, type AutomationDefinition, type Step } from "@shared/definition";
import type { RunTrace } from "@shared/trace";

export type DistillResult = { definition: AutomationDefinition; changes: string[] };

/**
 * Turns a successful run's evidence into an improved definition: folds healed
 * selectors and AI clicks into real steps, and disables steps that did nothing
 * useful, so the next run replays only the path that worked. Returns null when
 * nothing changed.
 */
export function distillFromRun(definition: AutomationDefinition, trace: RunTrace | undefined): DistillResult | null {
  if (!trace || trace.steps.length === 0) return null;
  const byId = new Map(trace.steps.map((entry) => [entry.stepId, entry]));
  const changes: string[] = [];

  const selectorValues = new Set<string>();
  for (const step of definition.steps) {
    if ("selectors" in step && step.selectors) {
      for (const selector of step.selectors) selectorValues.add(selector.value);
    }
  }

  const nextSteps: Step[] = [];

  for (const step of definition.steps) {
    const entry = byId.get(step.id);

    if (entry?.aiActions?.length) {
      for (const action of entry.aiActions) {
        if (action.action !== "click" || !action.path || selectorValues.has(action.path)) continue;
        selectorValues.add(action.path);
        nextSteps.push({
          id: `learned-${step.id}-${nextSteps.length}`,
          type: "click",
          selectors: [{ kind: "css", value: action.path, ...(action.name ? { name: action.name } : {}) }],
          enabled: true,
          optional: false,
          criticality: "optional",
          label: `Learned: click ${action.name ?? "control"}`,
        });
        changes.push(`learned a click before ${step.id}`);
      }
    }

    if (entry?.healed?.selector && "selectors" in step && step.selectors) {
      const value = entry.healed.selector;
      if (!step.selectors.some((selector) => selector.value === value)) {
        nextSteps.push({
          ...step,
          selectors: [
            { kind: "css" as const, value, ...(step.label ? { name: step.label } : {}) },
            ...step.selectors,
          ].slice(0, 8),
        });
        changes.push(`learned a selector for ${step.id}`);
        continue;
      }
    }

    if (entry && (entry.status === "skipped" || entry.status === "failed") && !entry.producedOutput) {
      if (step.enabled && stepCriticality(step) !== "required") {
        nextSteps.push({ ...step, enabled: false });
        changes.push(`disabled ineffective step ${step.id}`);
        continue;
      }
    }

    nextSteps.push(step);
  }

  if (changes.length === 0) return null;
  try {
    const next = parseDefinition({ ...definition, steps: nextSteps, aiReview: { pending: false } });
    return { definition: next, changes };
  } catch {
    return null;
  }
}
