import type { Step } from "@shared/definition";

export type AgentPlan = {
  objective: string;
  rules: string[];
  text: string;
};

/**
 * Reads the user's plain-language objective and the recorded steps, and derives
 * a short plan the runtime AI follows. Deterministic and fast (no model call);
 * the model still does the actual page reasoning.
 */
export function analyzePlan(objective: string, steps: Step[]): AgentPlan {
  const text = objective ?? "";
  const lower = text.toLowerCase();
  const rules: string[] = [];

  if (/\b(select|choose|pick|tick|check)\b/.test(lower) && /\b(first|1st|top)\b/.test(lower)) {
    rules.push("If a dialog or list of options is shown, select the FIRST option.");
  }
  if (/\b(continue|next|accept|confirm|submit|ok|proceed)\b/.test(lower)) {
    rules.push("After selecting, click Continue / Accept / Confirm.");
  }
  if (/\b(find|filter|only show|only get|search for|orders of|orders for)\b/.test(lower)) {
    rules.push("Filter the collected results to what the user asked for.");
  }
  if (/\b(all|every|entire)\b[^.]*\bpages?\b|\bpagination\b|\ball results\b/.test(lower)) {
    rules.push("Collect every page of results.");
  }

  const dataSteps = steps.filter(
    (step) =>
      step.type === "extract" ||
      step.type === "extractStructured" ||
      step.type === "extractApi" ||
      step.type === "intent",
  );
  if (dataSteps.length > 0) {
    rules.push(`Data is collected in step(s): ${dataSteps.map((step) => step.id).join(", ")}.`);
  }

  if (rules.length === 0) {
    rules.push("Follow the user objective and handle any unexpected dialog like a human would.");
  }

  return {
    objective: text,
    rules,
    text: rules.map((rule) => `- ${rule}`).join("\n"),
  };
}