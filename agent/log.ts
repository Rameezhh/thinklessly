import { prisma } from "@shared/db";
import { toJson } from "@shared/json";

export type AgentDecisionEntry = {
  jobId?: string;
  sessionId?: string;
  step: number;
  maskedElements: unknown;
  goal?: string;
  intentSpec?: unknown;
  action: string;
  element?: number;
  value?: string;
  reason?: string;
  layer: string;
  verified: boolean;
  latencyMs: number;
  trainingQuality?: boolean;
};

/** Best-effort learning log. Never allowed to break a run. */
export async function logAgentDecision(entry: AgentDecisionEntry): Promise<void> {
  try {
    await prisma.agentDecision.create({
      data: {
        jobId: entry.jobId ?? null,
        sessionId: entry.sessionId ?? null,
        step: String(entry.step),
        maskedElements: toJson(entry.maskedElements),
        goal: entry.goal ?? null,
        intentSpec: entry.intentSpec === undefined ? null : toJson(entry.intentSpec),
        action: entry.action,
        element: entry.element ?? null,
        value: entry.value ? entry.value.slice(0, 500) : null,
        reason: entry.reason ? entry.reason.slice(0, 300) : null,
        layer: entry.layer,
        verified: entry.verified,
        trainingQuality: entry.trainingQuality ?? (entry.verified && entry.layer !== "llm"),
        latencyMs: Math.max(0, Math.round(entry.latencyMs)),
      },
    });
  } catch {
    // Logging is observability only.
  }
}