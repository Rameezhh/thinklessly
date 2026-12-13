import type { Page } from "playwright";
import { isDomainAllowed, type AgentConfig } from "@shared/agent-config";
import { handleBlockers } from "./blocker-handler";
import { decide } from "./decide";
import { executeDecision } from "./executor";
import { logAgentDecision } from "./log";
import type { ModelClient } from "./model-client";
import { prunePage } from "./page-pruner";
import type { AgentStepRecord, GoalRunResult, ModelPriority } from "./types";
import type { LogFn } from "../worker/runner/types";
import type { Log } from "../worker/runner/obstruction";

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export type GoalRunOptions = {
  page: Page;
  goal: string;
  client: ModelClient;
  config: AgentConfig;
  log: LogFn;
  jobId?: string;
  sessionId?: string;
  priority?: ModelPriority;
  allowedDomains?: string[];
};

/**
 * decide -> execute -> verify loop, capped by AGENT_MAX_STEPS and a total
 * deadline. Every decision is written to `agent_decisions` (masked).
 */
export async function runGoal(options: GoalRunOptions): Promise<GoalRunResult> {
  const { page, goal, client, config, log } = options;
  const allowed = options.allowedDomains ?? config.allowedDomains;
  const deadline = Date.now() + config.totalTimeoutMs;
  const history: AgentStepRecord[] = [];
  const outputs: Record<string, unknown> = {};
  const obstructionLog: Log = (level, text, stepId) => Promise.resolve(log({ level, message: text, stepId }));

  for (let step = 1; step <= config.maxSteps; step += 1) {
    if (Date.now() > deadline) {
      return { status: "FAILED", steps: history, error: `Goal runner timed out after ${config.totalTimeoutMs}ms` };
    }

    const blocked = await handleBlockers(page, obstructionLog, `agent-${step}`);
    if (!blocked.ok) return { status: "NEEDS_HUMAN", steps: history, error: blocked.needsHuman };

    const prune = await prunePage(page);
    if (!isDomainAllowed(page.url(), allowed)) {
      return { status: "FAILED", steps: history, error: `Blocked navigation to ${page.url()}` };
    }
    if (prune.elements.length === 0 && prune.tables.length === 0) {
      return { status: "FAILED", steps: history, error: "No actionable elements found on the page." };
    }

    const started = Date.now();
    let decision;
    try {
      decision = await decide(client, {
        goal,
        prune,
        history,
        priority: options.priority ?? "api",
        timeoutMs: config.callTimeoutMs,
        compact: true,
      });
    } catch (error) {
      await logAgentDecision({
        jobId: options.jobId,
        sessionId: options.sessionId,
        step,
        maskedElements: prune.elements,
        goal,
        action: "fail",
        layer: "llm",
        verified: false,
        latencyMs: Date.now() - started,
      });
      return { status: "FAILED", steps: history, error: `Model decision failed: ${message(error)}` };
    }

    if (decision.action === "done") {
      await logAgentDecision({
        jobId: options.jobId,
        sessionId: options.sessionId,
        step,
        maskedElements: prune.elements,
        goal,
        action: decision.action,
        element: decision.element,
        value: decision.value,
        reason: decision.reason,
        layer: "llm",
        verified: true,
        latencyMs: Date.now() - started,
      });
      history.push({ step, action: decision.action, element: decision.element, layer: "llm", verified: true, reason: decision.reason });
      return { status: "SUCCESS", steps: history, outputs };
    }

    if (decision.action === "fail") {
      await logAgentDecision({
        jobId: options.jobId,
        sessionId: options.sessionId,
        step,
        maskedElements: prune.elements,
        goal,
        action: decision.action,
        element: decision.element,
        value: decision.value,
        reason: decision.reason,
        layer: "llm",
        verified: false,
        latencyMs: Date.now() - started,
      });
      history.push({ step, action: decision.action, element: decision.element, layer: "llm", verified: false, reason: decision.reason });
      return { status: "FAILED", steps: history, error: decision.reason };
    }

    const execution = await executeDecision(page, decision, prune, config.callTimeoutMs);
    const verified = execution.ok;
    if (execution.ok && execution.outputs) Object.assign(outputs, execution.outputs);

    await logAgentDecision({
      jobId: options.jobId,
      sessionId: options.sessionId,
      step,
      maskedElements: prune.elements,
      goal,
      action: decision.action,
      element: decision.element,
      value: decision.value,
      reason: decision.reason,
      layer: "llm",
      verified,
      latencyMs: Date.now() - started,
      trainingQuality: verified,
    });
    history.push({
      step,
      action: decision.action,
      element: decision.element,
      layer: "llm",
      verified,
      reason: decision.reason,
    });

    if (!execution.ok) {
      return { status: "FAILED", steps: history, error: execution.error };
    }
    if (!isDomainAllowed(page.url(), allowed)) {
      return { status: "FAILED", steps: history, error: `Action navigated to a disallowed domain: ${page.url()}` };
    }
  }

  return { status: "FAILED", steps: history, error: `Reached the ${config.maxSteps}-step limit before finishing.` };
}