import type { AgentConfig } from "@shared/agent-config";
import { ModelClient } from "./model-client";

export function createAgentClient(config: AgentConfig): ModelClient {
  return new ModelClient({
    baseUrl: config.llamaUrl,
    model: config.model,
    maxQueue: config.maxQueue,
  });
}

export { runGoal } from "./goal-runner";
export { decide, buildDecisionPrompt, DECISION_SCHEMA } from "./decide";
export { prunePage, buildPruneScript } from "./page-pruner";
export { detectTables, tableToExtractField } from "./table-detector";
export { healWithAgent } from "./healer";
export { executeDecision } from "./executor";
export { logAgentDecision } from "./log";
export { ModelClient } from "./model-client";
export { AGENT_SYSTEM_PROMPT } from "./system-prompt";