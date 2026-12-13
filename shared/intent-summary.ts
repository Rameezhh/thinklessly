import type { Step } from "./definition";

/**
 * Produces a plain-language description of what an automation does from its
 * recorded steps. This seeds the editable "What should this automation do?"
 * field so users always start from an AI-written draft instead of a blank box.
 */
export function summarizeAutomation(steps: Step[], startUrl: string, maxLength = 4000): string {
  const lines: string[] = [startUrl ? `Open ${startUrl}.` : "Open the starting page."];

  for (const step of steps) {
    switch (step.type) {
      case "goto":
        break;
      case "intent":
        lines.push(step.label ?? `Run the recorded intent (${step.intent.type}).`);
        break;
      case "extract":
        lines.push(step.label ?? `Read ${step.outputKey}.`);
        break;
      case "extractStructured":
        lines.push(step.label ?? `Collect the data into ${step.root.key}.`);
        break;
      case "extractApi":
        lines.push(step.label ?? `Collect ${step.outputKey} from the API.`);
        break;
      case "screenshot":
        lines.push(`Take a screenshot (${step.name}).`);
        break;
      case "fill":
        lines.push(
          step.label ??
            (step.value.mode === "field"
              ? `Enter ${step.value.key}.`
              : step.value.text
                ? `Type "${step.value.text}".`
                : "Clear the input."),
        );
        break;
      default:
        if (step.label) lines.push(step.label);
        break;
    }
  }

  return lines.join("\n").slice(0, maxLength);
}