import type { Page } from "playwright";
import { isDomainAllowed, type AgentConfig } from "@shared/agent-config";
import { isDangerousLabel } from "@shared/obstructions";
import { decide } from "./decide";
import { executeDecision } from "./executor";
import { logAgentDecision } from "./log";
import { prunePage } from "./page-pruner";
import type { ModelClient } from "./model-client";
import { findKnownOverlay } from "../worker/runner/obstruction-find";
import type { LogFn } from "../worker/runner/types";
import type { AgentStepRecord } from "./types";

export type PilotAction = { action: string; name?: string; path?: string; reason: string };
export type PilotOutcome = { acted: boolean; actions: number; reason: string; details: PilotAction[] };

/**
 * True when a dialog/overlay is on screen that likely needs handling before the
 * recorded steps can continue. Kept conservative so a sticky header is not
 * mistaken for a modal.
 */
export async function hasDetour(page: Page): Promise<boolean> {
  if (page.isClosed()) return false;

  const known = await findKnownOverlay(page).catch(() => null);
  if (known) return true;

  const modals = page.locator("[role='dialog'], [aria-modal='true'], dialog[open], [class*='modal' i]");
  const count = Math.min(await modals.count().catch(() => 0), 4);
  for (let index = 0; index < count; index += 1) {
    const modal = modals.nth(index);
    if (!(await modal.isVisible().catch(() => false))) continue;
    const hasControl = await modal
      .locator("button, a, [role='button'], input[type='submit']")
      .first()
      .isVisible()
      .catch(() => false);
    if (hasControl) return true;
  }

  // Custom interstitials that expose no ARIA/modal class are left to the
  // deterministic obstruction ladder and the failure-recovery pilot, so a sticky
  // header is never mistaken for a modal here.
  return false;
}

/**
 * Mid-run AI supervisor. Looks at the page, uses the user's objective, and takes
 * a few verified actions to get past an unexpected screen or error. Every action
 * is logged so the run shows the AI "thinking and acting".
 */
export async function runPilot(options: {
  page: Page;
  objective: string;
  context: string;
  client: ModelClient;
  config: AgentConfig;
  log: LogFn;
  stepId?: string;
  maxActions?: number;
}): Promise<PilotOutcome> {
  const { page, objective, context, client, config, log, stepId } = options;
  const maxActions = Math.max(1, Math.min(options.maxActions ?? config.pilotMaxActions, 5));
  let actions = 0;
  const history: AgentStepRecord[] = [];
  const details: PilotAction[] = [];
  const tried = new Set<string>();

  for (let index = 0; index < maxActions; index += 1) {
    if (page.isClosed()) break;
    const prune = await prunePage(page).catch(() => null);
    if (!prune || prune.elements.length === 0) break;

    const choseSomething = history.some(
      (record) => record.verified && (record.action === "click" || record.action === "select"),
    );
    const triedNote = history.length
      ? `ALREADY TRIED:\n${history
          .map((record) => `- ${record.action}${record.element !== undefined ? ` element ${record.element}` : ""} -> ${record.verified ? "ok" : "failed"} (${record.reason})`)
          .join("\n")}`
      : "";
    const focus = choseSomething
      ? "A choice has already been made. If a Continue/Accept/Confirm button is now enabled, click it to FINISH (do NOT select an option again)."
      : "If a dialog or list of options is shown, select the correct option first.";
    const goal = [
      `USER OBJECTIVE: ${objective || "(none)"}`,
      `CONTEXT: ${context}`,
      "The page shows an unexpected dialog/overlay or the automation is off-track.",
      "Look at the page text and the numbered elements (including dialog options, radio/checkbox/tiles).",
      focus,
      "Choose ONE action that moves toward the objective (e.g. select an option, click Continue/Close/Accept, or fill a required field).",
      triedNote,
      "Do not repeat an action that already failed; pick a different element or approach.",
      "Never choose pay, delete, unsubscribe, or other destructive actions.",
      "If the objective is already satisfied, reply done.",
    ]
      .filter(Boolean)
      .join("\n");

    let decision;
    try {
      decision = await decide(client, {
        goal,
        prune,
        history,
        priority: "api",
        timeoutMs: config.callTimeoutMs,
        compact: true,
      });
    } catch {
      break;
    }

    if (decision.action === "done" || decision.action === "fail") {
      return { acted: actions > 0, actions, reason: decision.reason, details };
    }

    const element =
      decision.element !== undefined
        ? prune.elements.find((entry) => entry.index === decision.element)
        : undefined;
    if (element && isDangerousLabel(element.name)) {
      await log({ level: "warn", message: `AI refused a destructive action ("${element.name}")`, stepId });
      break;
    }

    // Never repeat a *failed* action; successful ones are tracked in history.
    const actionKey = `${decision.action}:${decision.element ?? ""}`;
    if (tried.has(actionKey)) break;

    const started = Date.now();
    const execution = await executeDecision(page, decision, prune, Math.min(config.callTimeoutMs, 15000));
    await logAgentDecision({
      step: index + 1,
      maskedElements: prune.elements,
      goal,
      action: decision.action,
      element: decision.element,
      value: decision.value,
      reason: decision.reason,
      layer: "llm",
      verified: execution.ok,
      latencyMs: Date.now() - started,
      trainingQuality: execution.ok,
    });
    actions += 1;
    history.push({
      step: actions,
      action: decision.action,
      element: decision.element,
      layer: "llm",
      verified: execution.ok,
      reason: decision.reason,
    });

    if (!execution.ok) {
      tried.add(actionKey);
      await log({ level: "warn", message: `AI action failed (${execution.error}); trying a different approach.`, stepId });
      continue;
    }
    await log({
      level: "info",
      message: `AI ${decision.action}${element ? ` "${element.name}"` : ""} — ${decision.reason}`,
      stepId,
    });
    details.push({ action: decision.action, name: element?.name, path: element?.path, reason: decision.reason });
    if (!isDomainAllowed(page.url(), config.allowedDomains)) break;
  }

  return {
    acted: actions > 0,
    actions,
    reason: actions > 0 ? "AI acted on the page" : "AI found nothing to do",
    details,
  };
}