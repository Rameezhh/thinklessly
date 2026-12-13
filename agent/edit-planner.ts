import { agentConfig, type AgentConfig } from "@shared/agent-config";
import type { AutomationDefinition, Step } from "@shared/definition";
import { createAgentClient } from "./index";
import { applyEditProgram, editProgramSchema, type EditProgram } from "./edit-ops";
import { logAgentDecision } from "./log";
import type { JsonSchema } from "./model-client";

export type EditContext = {
  url?: string;
  failedStepId?: string;
  error?: string;
  rowCount?: number;
  tables?: { headers: string[]; rowCount: number }[];
};

const STEP_TYPES = [
  "goto { url }",
  "click { selectors }",
  "fill { selectors, value, secret? }",
  "select { selectors, value }",
  "check { selectors, checked }",
  "press { key, selectors? }",
  "wait { kind: ms|selector|url|networkIdle, value }",
  "extractStructured { selectors, root (list/value/object) }",
  "extract { selectors, outputKey }",
  "screenshot { name, fullPage? }",
  "assert { kind, selectors?, value? }",
  "scroll helpers are done by pagination.mode on extractStructured",
];

const EDIT_SYSTEM_PROMPT = `You edit a browser automation. You receive the current steps, optional run context, and the user's instruction. Return ONLY a JSON object with an "ops" array — a whitelisted edit program.

Allowed ops:
- {"op":"add_step","position":{"mode":"end"|"start"|"before"|"after","stepId"?} ,"step":{...}} add a step (give it a unique "id", a "type", and its fields).
- {"op":"remove_step","stepId":"..."} delete a step that is wrong or redundant.
- {"op":"set_enabled","stepId":"...","enabled":false} disable a harmful step.
- {"op":"set_criticality","stepId":"...","criticality":"required"|"preferred"|"optional"}
- {"op":"set_selectors","stepId":"...","selectors":[{"kind":"css"|"testid"|"text"|"label"|"role"|"placeholder","value":"...","name"?}]}
- {"op":"update_step","stepId":"...","patch":{...}} change fields of a step.
- {"op":"set_pagination","stepId":"...","mode":"scroll"|"next_button"|"load_more","minRows"?:N,"maxIterations"?:N,"stopWhenNoGrowth"?:N} make an extraction loop (use mode "scroll" with minRows when the user wants a minimum row count).
- {"op":"reorder","stepIds":[...]} set the full step order (only if you list every id).
- {"op":"set_objective","text":"..."} update the plain-language objective.

Rules:
- Change the FLOW (steps), not just the objective. Only use set_objective when the user is describing the goal in words.
- Keep positions correct: e.g. a scroll/loop extraction must run AFTER the page is open and BEFORE reading data.
- Use pagination.mode "scroll" + minRows for "scroll until N rows".
- Do not invent steps the page cannot do. Do not touch credentials.
- Reference steps only by their existing "id".
- Return JSON only, no prose.`;

const EDIT_PROGRAM_SCHEMA: JsonSchema = {
  type: "object",
  additionalProperties: false,
  required: ["ops"],
  properties: {
    summary: { type: "string", maxLength: 300 },
    ops: {
      type: "array",
      minItems: 1,
      maxItems: 50,
      items: {
        type: "object",
        additionalProperties: true,
        required: ["op"],
        properties: {
          op: {
            type: "string",
            enum: [
              "add_step",
              "remove_step",
              "set_enabled",
              "set_criticality",
              "set_selectors",
              "update_step",
              "set_pagination",
              "reorder",
              "set_objective",
            ],
          },
          stepId: { type: "string" },
          enabled: { type: "boolean" },
          criticality: { type: "string", enum: ["required", "preferred", "optional"] },
          mode: { type: "string", enum: ["next_button", "scroll", "load_more"] },
          minRows: { type: "integer" },
          maxPages: { type: "integer" },
          maxIterations: { type: "integer" },
          stopWhenNoGrowth: { type: "integer" },
          text: { type: "string" },
          selectors: { type: "array" },
          position: { type: "object" },
          step: { type: "object" },
          patch: { type: "object" },
          stepIds: { type: "array", items: { type: "string" } },
        },
      },
    },
  },
};

function selectorSummary(step: Step): string {
  if (!("selectors" in step) || !step.selectors) return "";
  return step.selectors
    .slice(0, 4)
    .map((selector) => `${selector.kind}:${selector.name ?? selector.value}`.slice(0, 60))
    .join(", ");
}

function stepSummary(step: Step, index: number): string {
  const label = "label" in step && step.label ? ` label="${step.label}"` : "";
  const enabled = step.enabled ? "" : " disabled";
  const selectors = selectorSummary(step);
  const extras: string[] = [];
  if (step.type === "extractStructured") {
    extras.push(`root=${step.root.kind}:${step.root.key}`);
    if (step.pagination) extras.push(`pagination=${step.pagination.mode ?? "next_button"}${step.pagination.minRows ? ` minRows=${step.pagination.minRows}` : ""}`);
  }
  if (step.type === "goto") extras.push(`url=${step.url}`);
  if (step.type === "press") extras.push(`key=${step.key}`);
  return `${index}. id=${step.id} type=${step.type}${label}${enabled}${selectors ? ` selectors=[${selectors}]` : ""}${extras.length ? ` ${extras.join(" ")}` : ""}`;
}

export function describeDefinition(definition: AutomationDefinition): string {
  return definition.steps.map((step, index) => stepSummary(step, index)).join("\n");
}

export function buildEditPrompt(definition: AutomationDefinition, context: EditContext, instruction: string): string {
  const contextLines: string[] = [];
  if (context.url) contextLines.push(`URL: ${context.url}`);
  if (context.rowCount !== undefined) contextLines.push(`Last run collected ${context.rowCount} row(s).`);
  if (context.failedStepId) contextLines.push(`Failed step: ${context.failedStepId}`);
  if (context.error) contextLines.push(`Error: ${context.error.slice(0, 300)}`);
  if (context.tables?.length) {
    contextLines.push(
      `Tables: ${context.tables
        .slice(0, 3)
        .map((table) => `[${table.headers.slice(0, 8).join(", ")}] ${table.rowCount} rows`)
        .join("; ")}`,
    );
  }

  return [
    `OBJECTIVE: ${definition.intent ?? "(none)"}`,
    `CURRENT STEPS:`,
    describeDefinition(definition),
    contextLines.length ? `RUN CONTEXT:\n${contextLines.join("\n")}` : "",
    `AVAILABLE STEP TYPES:\n${STEP_TYPES.join("\n")}`,
    `USER INSTRUCTION: ${instruction}`,
    `Return the JSON edit program.`,
  ]
    .filter(Boolean)
    .join("\n");
}

/** Asks the model for an edit program. Returns null when the model is off/unavailable/invalid. */
export async function planEditProgram(
  definition: AutomationDefinition,
  instruction: string,
  context: EditContext = {},
  options: { config?: AgentConfig } = {},
): Promise<EditProgram | null> {
  const config = options.config ?? agentConfig();
  if (!config.enabled) return null;
  const client = createAgentClient(config);
  const health = await client.health().catch(() => ({ ok: false, latencyMs: 0 }));
  if (!health.ok) return null;

  const raw = await client
    .request<unknown>({
      system: EDIT_SYSTEM_PROMPT,
      user: buildEditPrompt(definition, context, instruction),
      schema: EDIT_PROGRAM_SCHEMA,
      priority: "api",
      // Cap the wait so the web edit falls back to rules quickly on a slow or
      // untrained model instead of hanging the request for the full timeout.
      timeoutMs: Math.min(config.callTimeoutMs, 20_000),
      // Edit programs are small; a concise program lets a CPU-bound model reply
      // within the timeout (a trained adapter emits ~50-token programs).
      maxTokens: 256,
    })
    .catch(() => null);
  if (raw === null || raw === undefined) return null;

  const parsed = editProgramSchema.safeParse(raw);
  return parsed.success ? parsed.data : null;
}

/**
 * Model-first edit: returns the edited definition, or null so the caller can
 * fall back to the deterministic rule editor.
 */
export async function editDefinitionWithAI(
  definition: AutomationDefinition,
  instruction: string,
  context: EditContext = {},
  options: { config?: AgentConfig } = {},
): Promise<{ definition: AutomationDefinition; message: string } | null> {
  const started = Date.now();
  const program = await planEditProgram(definition, instruction, context, options).catch(() => null);
  if (!program) return null;
  try {
    const next = applyEditProgram(definition, program);
    // The prompt + program pair is training data for the edit task (self-improving).
    await logAgentDecision({
      step: 0,
      maskedElements: {},
      goal: instruction,
      intentSpec: { prompt: buildEditPrompt(definition, context, instruction), program },
      action: "edit",
      layer: "llm",
      verified: true,
      trainingQuality: true,
      latencyMs: Date.now() - started,
    });
    return {
      definition: next,
      message: program.summary ? `AI applied: ${program.summary}` : `AI applied ${program.ops.length} change(s).`,
    };
  } catch {
    return null;
  }
}
