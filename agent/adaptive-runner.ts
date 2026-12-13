import type { Page } from "playwright";
import type { AgentConfig } from "@shared/agent-config";
import { createAgentClient } from "./index";
import { runGoal } from "./goal-runner";
import type { LogFn } from "../worker/runner/types";

export type RecoveryOptions = {
  page: Page;
  /** What the step is trying to achieve, in plain language. */
  goal: string;
  config: AgentConfig;
  log: LogFn;
};

/**
 * Opt-in adaptive recovery: when a required step fails and the local model is
 * healthy, the agent tries to reach the step's goal on its own (skipping
 * distractions, improvising the next action) and the run continues if it
 * succeeds. With the agent off or unavailable this is a no-op, so the
 * deterministic path is unchanged.
 */
export async function recoverStep(options: RecoveryOptions): Promise<boolean> {
  if (!options.config.enabled || !options.config.goalEnabled) return false;

  const client = createAgentClient(options.config);
  const health = await client.health().catch(() => ({ ok: false, latencyMs: 0 }));
  if (!health.ok) return false;

  const result = await runGoal({
    page: options.page,
    goal: options.goal,
    client,
    config: options.config,
    log: options.log,
    priority: "api",
  }).catch(() => null);

  return result?.status === "SUCCESS";
}