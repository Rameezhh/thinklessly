import type { Page } from "playwright";
import type { Step } from "@shared/definition";
import type { ModelClient } from "./model-client";
import { decide } from "./decide";
import { healLocator } from "../worker/runner/heal";
import { prunePage } from "./page-pruner";
import type { LogFn } from "../worker/runner/types";
import type { ResolvedElement } from "./types";

function goalFromStep(step: Step): string {
  const label = "label" in step && step.label ? step.label : step.type;
  const selectors = "selectors" in step && step.selectors ? step.selectors : [];
  const names = selectors
    .map((selector) => selector.name || selector.value)
    .filter(Boolean)
    .slice(0, 3)
    .join(", ");
  return `Find the control to ${label}${names ? ` (${names})` : ""}`;
}

/**
 * Healer ladder: saved selectors are tried by the caller; this adds rules, then
 * (only when rules are not confident) the LLM. Each result reports its layer.
 */
export async function healWithAgent(
  page: Page,
  step: Step,
  log: LogFn,
  options: { client?: ModelClient; timeoutMs?: number; stepId?: string } = {},
): Promise<ResolvedElement | null> {
  const healed = await healLocator(page, step, log, options.stepId).catch(() => null);
  if (healed) return { locator: healed.locator, layer: "rules", confidence: 0.6, selector: healed.selector?.value };

  if (!options.client) return null;

  const prune = await prunePage(page);
  if (prune.elements.length === 0) return null;

  const timeoutMs = options.timeoutMs ?? 15_000;
  const decision = await decide(options.client, {
    goal: goalFromStep(step),
    prune,
    history: [],
    priority: "api",
    timeoutMs,
    compact: true,
  }).catch(() => null);
  if (!decision || decision.action === "done" || decision.action === "fail" || decision.element === undefined) {
    return null;
  }

  const element = prune.elements.find((entry) => entry.index === decision.element);
  if (!element) return null;
  const locator = page.locator(element.path).first();
  const visible = await locator
    .waitFor({ state: "visible", timeout: 2000 })
    .then(() => true)
    .catch(() => false);
  if (!visible) return null;

  await log({
    level: "warn",
    message: `Healed step with the LLM (${element.role} "${element.name}")`,
    stepId: options.stepId,
  });
  return { locator, layer: "llm", confidence: 0.5, selector: element.path };
}