import { z } from "zod";
import type { ModelClient, JsonSchema } from "./model-client";
import { AGENT_SYSTEM_PROMPT, FEW_SHOTS } from "./system-prompt";
import type { AgentStepRecord, Decision, ModelPriority, PruneResult } from "./types";

export const DECISION_SCHEMA: JsonSchema = {
  type: "object",
  additionalProperties: false,
  required: ["action", "reason"],
  properties: {
    action: {
      type: "string",
      enum: ["click", "type", "select", "upload", "wait", "scroll", "extract", "done", "fail"],
    },
    element: { type: "integer", minimum: 1 },
    value: { type: "string" },
    reason: { type: "string", maxLength: 200 },
  },
};

const decisionSchema = z.object({
  action: z.enum(["click", "type", "select", "upload", "wait", "scroll", "extract", "done", "fail"]),
  element: z.number().int().positive().optional(),
  value: z.string().max(4000).optional(),
  reason: z.string().min(1).max(200),
});

const MAX_ELEMENTS_IN_PROMPT = 80;

export function buildDecisionPrompt(input: {
  goal: string;
  prune: PruneResult;
  history: AgentStepRecord[];
}): string {
  const elements = input.prune.elements.slice(0, MAX_ELEMENTS_IN_PROMPT);
  const lines = elements.map((element) => {
    const bits = [`${element.index}`, element.role || element.tag];
    if (element.name) bits.push(JSON.stringify(element.name));
    if (element.type) bits.push(`type=${element.type}`);
    if (element.disabled) bits.push("disabled");
    return bits.join(" ");
  });

  const history = input.history.length
    ? input.history.map((record) => `- step ${record.step}: ${record.action} -> ${record.verified ? "verified" : "failed"} (${record.reason})`).join("\n")
    : "(none)";

  const tables = input.prune.tables
    .slice(0, 4)
    .map((table) => {
      const columns = table.columns.map((column) => `${column.name}:${column.type}`).join(", ");
      const filters = table.filterControls.length ? ` filters=[${table.filterControls.join(", ")}]` : "";
      const sortable = table.sortableHeaders.length ? ` sortable=[${table.sortableHeaders.join(", ")}]` : "";
      return `- ${table.headers.join(" | ")}${filters}${sortable} (${table.rowCount} rows) [${columns}]`;
    })
    .join("\n");

  return [
    `GOAL: ${input.goal}`,
    input.prune.url ? `URL: ${input.prune.url}` : "",
    `ELEMENTS:`,
    ...lines,
    tables ? `TABLES:\n${tables}` : "",
    `PREVIOUS STEPS:\n${history}`,
    `Reply with one JSON action.`,
  ]
    .filter(Boolean)
    .join("\n");
}

function fewShotBlock(): string {
  return FEW_SHOTS.map((shot) => `USER:\n${shot.user}\nASSISTANT:\n${shot.assistant}`).join("\n\n");
}

export async function decide(
  client: ModelClient,
  input: {
    goal: string;
    prune: PruneResult;
    history: AgentStepRecord[];
    priority?: ModelPriority;
    timeoutMs: number;
  },
): Promise<Decision> {
  const user = `${fewShotBlock()}\n\n---\n\n${buildDecisionPrompt(input)}`;
  const raw = await client.request<unknown>({
    system: AGENT_SYSTEM_PROMPT,
    user,
    schema: DECISION_SCHEMA,
    priority: input.priority ?? "api",
    timeoutMs: input.timeoutMs,
    maxTokens: 256,
  });

  const parsed = decisionSchema.safeParse(raw);
  if (!parsed.success) throw new Error("Model returned an invalid decision");
  const decision = parsed.data;

  const byIndex = new Map(input.prune.elements.map((element) => [element.index, element]));
  if (decision.element !== undefined && !byIndex.has(decision.element)) {
    throw new Error(`Model referenced an unknown element ${decision.element}`);
  }
  if (["click", "type", "select", "upload", "extract"].includes(decision.action) && decision.element === undefined) {
    throw new Error(`Action "${decision.action}" requires an element index`);
  }
  return decision;
}