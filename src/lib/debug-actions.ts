"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { prisma } from "@shared/db";
import { DefinitionError, parseDefinition, type AutomationDefinition } from "@shared/definition";
import { toJson } from "@shared/json";
import { findAutomation } from "./ownership";
import { requireUser } from "./session";

export type DebugSaveState = { error?: string };

const idSchema = z.string().min(1);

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

/**
 * Saves the steps captured during a live debug session as a new version of the
 * existing automation. Fields, credentials, settings and the goal are preserved;
 * only the steps (the flow the user just fixed in front of them) are replaced.
 */
export async function saveDebugVersionAction(
  automationId: string,
  _previousState: DebugSaveState,
  formData: FormData,
): Promise<DebugSaveState> {
  const user = await requireUser();
  if (!idSchema.safeParse(automationId).success) return { error: "Invalid automation." };

  const raw = formData.get("stepsJson");
  if (typeof raw !== "string" || raw.length < 2 || raw.length > 1_000_000) {
    return { error: "Invalid recorded steps." };
  }

  let steps: unknown;
  try {
    steps = JSON.parse(raw);
  } catch {
    return { error: "Invalid recorded steps." };
  }

  const automation = await findAutomation(user.teamId, automationId);
  if (!automation?.currentVersion) return { error: "Automation not found." };

  let definition: AutomationDefinition;
  try {
    definition = parseDefinition(automation.currentVersion.definition);
  } catch {
    return { error: "The stored definition is invalid." };
  }

  let updated: AutomationDefinition;
  try {
    updated = parseDefinition({ ...definition, steps });
  } catch (error) {
    return {
      error: error instanceof DefinitionError ? error.issues.join("\n") : "Those steps are invalid.",
    };
  }

  try {
    await saveVersion(automation.id, updated);
  } catch {
    return { error: "Could not save the fixed automation. Please try again." };
  }

  revalidatePath(`/dashboard/automations/${automation.id}`);
  revalidatePath("/dashboard/automations");
  redirect(`/dashboard/automations/${automation.id}`);
}