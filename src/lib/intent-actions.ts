"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { prisma } from "@shared/db";
import { DefinitionError, parseDefinition, type AutomationDefinition } from "@shared/definition";
import { toJson } from "@shared/json";
import { editDefinition } from "@agent/definition-editor";
import { editDefinitionWithAI } from "@agent/edit-planner";
import { findAutomation } from "./ownership";
import { requireUser } from "./session";

export type IntentState = { error?: string; message?: string };

const idSchema = z.string().min(1);
const textSchema = z.string().max(4000);

async function load(
  teamId: string,
  automationId: string,
): Promise<{ automationId: string; definition: AutomationDefinition } | null> {
  const automation = await findAutomation(teamId, automationId);
  if (!automation?.currentVersion) return null;
  try {
    return { automationId: automation.id, definition: parseDefinition(automation.currentVersion.definition) };
  } catch {
    return null;
  }
}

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

/** Saves the plain-language goal the user (or AI) wrote for this automation. */
export async function saveIntentAction(automationId: string, text: string): Promise<IntentState> {
  const user = await requireUser();
  if (!idSchema.safeParse(automationId).success) return { error: "Invalid automation." };
  const parsed = textSchema.safeParse(text);
  if (!parsed.success) return { error: "The description is too long." };

  const loaded = await load(user.teamId, automationId);
  if (!loaded) return { error: "Automation not found." };

  let updated: AutomationDefinition;
  try {
    updated = parseDefinition({
      ...loaded.definition,
      intent: parsed.data.trim() || undefined,
      aiReview: { pending: true },
    });
  } catch (error) {
    return {
      error: error instanceof DefinitionError ? error.issues.join("\n") : "Invalid description.",
    };
  }

  try {
    await saveVersion(loaded.automationId, updated);
  } catch {
    return { error: "Could not save. Please try again." };
  }
  revalidatePath(`/dashboard/automations/${loaded.automationId}`);
  return { message: "Saved the automation description." };
}

/** Applies a natural-language edit to the current version. */
export async function aiEditAutomationAction(
  automationId: string,
  instruction: string,
): Promise<IntentState> {
  const user = await requireUser();
  if (!idSchema.safeParse(automationId).success) return { error: "Invalid automation." };
  const parsed = textSchema.safeParse(instruction);
  if (!parsed.success) return { error: "The instruction is too long." };

  const loaded = await load(user.teamId, automationId);
  if (!loaded) return { error: "Automation not found." };

  // Model-first: the AI reads the instruction and edits the FLOW. Falls back to
  // the deterministic rule editor when the model is off or unavailable.
  const ai = await editDefinitionWithAI(loaded.definition, parsed.data).catch(() => null);
  let definition: AutomationDefinition;
  let message: string;
  if (ai) {
    definition = ai.definition;
    message = ai.message;
  } else {
    const result = editDefinition(loaded.definition, parsed.data);
    if (!result.ok) return { error: result.message };
    definition = result.definition;
    message = result.message;
  }

  try {
    await saveVersion(loaded.automationId, definition);
  } catch {
    return { error: "Could not save the edit. Please try again." };
  }
  revalidatePath(`/dashboard/automations/${loaded.automationId}`);
  revalidatePath("/dashboard/automations");
  return { message };
}