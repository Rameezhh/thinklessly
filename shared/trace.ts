/**
 * Evidence captured during a run that the distiller uses to improve the
 * automation: which steps succeeded, which had to be healed, and what the AI
 * did. Kept in a shared module so both the worker and the agent can use it
 * without a dependency cycle.
 */
export type HealRecord = { selector: string; layer: string };

export type AiActionRecord = { action: string; name?: string; path?: string; reason?: string };

export type StepTrace = {
  stepId: string;
  type: string;
  status: "ok" | "failed" | "skipped";
  healed?: HealRecord;
  aiActions?: AiActionRecord[];
  /** True when the step wrote a goal output (never pruned or disabled). */
  producedOutput?: boolean;
};

export type RunTrace = { steps: StepTrace[] };
