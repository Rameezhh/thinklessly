"use server";

import bcrypt from "bcryptjs";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { prisma } from "@shared/db";
import { requireAdmin } from "./session";

export type AdminFormState = { error?: string; ok?: boolean };

const idSchema = z.string().min(1).max(64);

const settingsSchema = z.object({
  teamId: idSchema,
  name: z.string().trim().min(2, "Team name must be at least 2 characters.").max(80),
  plan: z.enum(["FREE", "PRO", "ADMIN", "CUSTOM"]),
  status: z.enum(["ACTIVE", "PAUSED"]),
  dailyRunLimit: z.union([z.literal(""), z.coerce.number().int().min(0).max(100_000)]),
  dailyApiLimit: z.union([z.literal(""), z.coerce.number().int().min(0).max(100_000)]),
  allowAutomations: z.boolean(),
  allowApi: z.boolean(),
  allowScheduling: z.boolean(),
  allowRecording: z.boolean(),
});

function formString(formData: FormData, key: string): string {
  const value = formData.get(key);
  return typeof value === "string" ? value : "";
}

function revalidateTeam(teamId: string): void {
  revalidatePath("/dashboard/admin");
  revalidatePath(`/dashboard/admin/${teamId}`);
}

export async function saveTeamSettingsAction(
  _previousState: AdminFormState,
  formData: FormData,
): Promise<AdminFormState> {
  await requireAdmin();

  const parsed = settingsSchema.safeParse({
    teamId: formString(formData, "teamId"),
    name: formString(formData, "name"),
    plan: formString(formData, "plan"),
    status: formString(formData, "status"),
    dailyRunLimit: formString(formData, "dailyRunLimit").trim(),
    dailyApiLimit: formString(formData, "dailyApiLimit").trim(),
    allowAutomations: formData.get("allowAutomations") === "on",
    allowApi: formData.get("allowApi") === "on",
    allowScheduling: formData.get("allowScheduling") === "on",
    allowRecording: formData.get("allowRecording") === "on",
  });

  if (!parsed.success) {
    return { error: parsed.error.issues[0]?.message ?? "Invalid team settings." };
  }

  const data = parsed.data;
  try {
    await prisma.team.update({
      where: { id: data.teamId },
      data: {
        name: data.name,
        plan: data.plan,
        status: data.status,
        dailyRunLimit: data.dailyRunLimit === "" ? null : data.dailyRunLimit,
        dailyApiLimit: data.dailyApiLimit === "" ? null : data.dailyApiLimit,
        allowAutomations: data.allowAutomations,
        allowApi: data.allowApi,
        allowScheduling: data.allowScheduling,
        allowRecording: data.allowRecording,
      },
    });
  } catch {
    return { error: "Could not update this team." };
  }

  revalidateTeam(data.teamId);
  return { ok: true };
}

export async function toggleTeamStatusAction(teamId: string): Promise<void> {
  await requireAdmin();
  const parsed = idSchema.safeParse(teamId);
  if (!parsed.success) return;

  const team = await prisma.team.findUnique({
    where: { id: parsed.data },
    select: { status: true },
  });
  if (!team) return;

  await prisma.team.update({
    where: { id: parsed.data },
    data: { status: team.status === "ACTIVE" ? "PAUSED" : "ACTIVE" },
  });
  revalidateTeam(parsed.data);
}

export async function toggleUserSuspensionAction(userId: string): Promise<void> {
  const admin = await requireAdmin();
  const parsed = idSchema.safeParse(userId);
  if (!parsed.success || parsed.data === admin.id) return;

  const user = await prisma.user.findUnique({
    where: { id: parsed.data },
    select: { isSuspended: true },
  });
  if (!user) return;

  await prisma.user.update({
    where: { id: parsed.data },
    data: { isSuspended: !user.isSuspended },
  });
  revalidatePath("/dashboard/admin", "layout");
}

const passwordSchema = z
  .object({
    userId: idSchema,
    newPassword: z
      .string()
      .min(8, "Password must be at least 8 characters.")
      .max(72, "Password must be at most 72 characters."),
    confirmPassword: z.string().min(1, "Confirm the password."),
  })
  .refine((value) => value.newPassword === value.confirmPassword, {
    message: "Passwords do not match.",
    path: ["confirmPassword"],
  });

export async function adminSetPasswordAction(
  _previousState: AdminFormState,
  formData: FormData,
): Promise<AdminFormState> {
  await requireAdmin();

  const parsed = passwordSchema.safeParse({
    userId: formString(formData, "userId"),
    newPassword: formString(formData, "newPassword"),
    confirmPassword: formString(formData, "confirmPassword"),
  });
  if (!parsed.success) {
    return { error: parsed.error.issues[0]?.message ?? "Invalid password." };
  }

  const user = await prisma.user.findUnique({ where: { id: parsed.data.userId }, select: { id: true } });
  if (!user) return { error: "Customer not found." };

  const passwordHash = await bcrypt.hash(parsed.data.newPassword, 10);
  await prisma.user.update({ where: { id: user.id }, data: { passwordHash } });
  return { ok: true };
}
