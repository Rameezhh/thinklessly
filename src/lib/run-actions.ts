"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { prisma } from "@shared/db";
import { DefinitionError, parseDefinition, type AutomationDefinition } from "@shared/definition";
import { fromJson, toJson } from "@shared/json";
import { enqueueRun } from "@shared/queue";
import { teamBlockedMessage } from "@shared/team-limits";
import { editDefinition } from "@agent/definition-editor";
import { editDefinitionWithAI } from "@agent/edit-planner";
import { findAutomation, findRun } from "./ownership";
import { requireUser } from "./session";

export type RunActionState = { error?: string };

const idSchema = z.string().min(1);
const instructionSchema = z.string().max(4000);

async function saveVersion(automationId: string, definition: AutomationDefinition): Promise<void> {
  await prisma.$transaction(async (tx) => {
    const latest = await tx.automationVersion.aggregate({
      where: { automationId },
      _max: { versionNumber: true },
    });
    const next = (latest._max.versionNumber ?? 0) + 1;
    const version = await tx.automationVersion.create({
      data: { automationId, versionNumber: next, definition: toJson(definition) },
    });
    await tx.automation.update({ where: { id: automationId }, data: { currentVersionId: version.id } });
  });
}

function failedStepFromLogs(logs: { level: string; stepId: string | null }[]): string | null {
  for (let index = logs.length - 1; index >= 0; index -= 1) {
    const log = logs[index];
    if (log?.level === "error" && log.stepId) return log.stepId;
  }
  return null;
}

function outputRowCount(outputs: string | null): number | undefined {
  if (!outputs) return undefined;
  try {
    const parsed = JSON.parse(outputs) as Record<string, unknown>;
    for (const value of Object.values(parsed)) {
      if (Array.isArray(value)) return value.length;
      if (value && typeof value === "object") {
        const rows = (value as Record<string, unknown>).rows;
        if (Array.isArray(rows)) return rows.length;
        if (rows && typeof rows === "object") return Object.keys(rows).length;
      }
    }
  } catch {
    // Outputs may be malformed; the context is best-effort only.
  }
  return undefined;
}

function defaultFixInstruction(
  error: string | null,
  failedStepId: string | null,
  definition: AutomationDefinition,
): string {
  if (!failedStepId) return "";
  const index = definition.steps.findIndex((step) => step.id === failedStepId);
  if (index < 0) return "";
  return `make step ${index + 1} optional`;
}

/** Re-queues a failed run with the same inputs and the current version. */
export async function rerunAction(runId: string): Promise<RunActionState> {
  const user = await requireUser();
  if (!idSchema.safeParse(runId).success) return { error: "Invalid run." };

  const run = await findRun(user.teamId, runId);
  if (!run) return { error: "Run not found." };

  const inputs = fromJson<Record<string, unknown>>(run.inputs ?? "{}", {});
  let newRunId: string;
  try {
    const created = await enqueueRun({ automationId: run.automationId, inputs, triggerSource: "MANUAL" });
    newRunId = created.id;
  } catch (error) {
    return { error: teamBlockedMessage(error) ?? "Could not queue the run. Please try again." };
  }

  revalidatePath("/dashboard");
  redirect(`/dashboard/runs/${newRunId}`);
}

/**
 * Asks the AI (deterministic rules) to fix the automation from the run error and
 * the failing step, saves a new version, then runs it again.
 */
export async function aiFixAndRerunAction(
  runId: string,
  instruction: string,
): Promise<RunActionState> {
  const user = await requireUser();
  if (!idSchema.safeParse(runId).success) return { error: "Invalid run." };
  const parsedInstruction = instructionSchema.safeParse(instruction ?? "");
  if (!parsedInstruction.success) return { error: "The fix description is too long." };

  const run = await findRun(user.teamId, runId);
  if (!run) return { error: "Run not found." };

  const automation = await findAutomation(user.teamId, run.automationId);
  if (!automation?.currentVersion) return { error: "This automation has no version to edit." };

  let definition: AutomationDefinition;
  try {
    definition = parseDefinition(automation.currentVersion.definition);
  } catch (error) {
    return { error: error instanceof DefinitionError ? error.issues.join("\n") : "The definition is invalid." };
  }

  const failedStepId = failedStepFromLogs(run.logs);
  const instructionText =
    parsedInstruction.data.trim() || defaultFixInstruction(run.error, failedStepId, definition);
  if (!instructionText) {
    return { error: "The AI could not tell what to change. Describe the fix, e.g. \"make step 3 optional\"." };
  }

  // Model-first: fix the FLOW from the instruction + the run's context. Falls
  // back to the deterministic rule editor when the model is off/unavailable.
  const context = {
    failedStepId: failedStepId ?? undefined,
    error: run.error ?? undefined,
    rowCount: outputRowCount(run.outputs),
  };
  const ai = await editDefinitionWithAI(definition, instructionText, context).catch(() => null);
  let fixedDefinition: AutomationDefinition;
  if (ai) {
    fixedDefinition = ai.definition;
  } else {
    const edited = editDefinition(definition, instructionText);
    if (!edited.ok) return { error: edited.message };
    fixedDefinition = edited.definition;
  }

  try {
    await saveVersion(automation.id, fixedDefinition);
  } catch {
    return { error: "Could not save the fix. Please try again." };
  }

  const inputs = fromJson<Record<string, unknown>>(run.inputs ?? "{}", {});
  let newRunId: string;
  try {
    const created = await enqueueRun({ automationId: run.automationId, inputs, triggerSource: "MANUAL" });
    newRunId = created.id;
  } catch (error) {
    revalidatePath(`/dashboard/runs/${runId}`);
    return { error: teamBlockedMessage(error) ?? "Fix saved, but the run could not be queued." };
  }

  revalidatePath(`/dashboard/automations/${automation.id}`);
  revalidatePath("/dashboard");
  redirect(`/dashboard/runs/${newRunId}`);
}