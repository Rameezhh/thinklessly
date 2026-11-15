import { prisma } from "./db";
import type { TriggerSource } from "./queue";

export type TeamControls = {
  id: string;
  status: string;
  dailyRunLimit: number | null;
  dailyApiLimit: number | null;
  allowAutomations: boolean;
  allowApi: boolean;
  allowScheduling: boolean;
  allowRecording: boolean;
};

export class TeamBlockedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TeamBlockedError";
  }
}

function startOfUtcDay(): Date {
  const now = new Date();
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
}

export async function getTeamControls(teamId: string): Promise<TeamControls | null> {
  return prisma.team.findUnique({
    where: { id: teamId },
    select: {
      id: true,
      status: true,
      dailyRunLimit: true,
      dailyApiLimit: true,
      allowAutomations: true,
      allowApi: true,
      allowScheduling: true,
      allowRecording: true,
    },
  });
}

/**
 * Central gate for every run. Manual, API, cron and timer runs all pass through
 * here, so pausing a customer or hitting a daily cap is enforced in one place.
 */
export async function assertRunAllowed(teamId: string, source: TriggerSource): Promise<void> {
  const team = await getTeamControls(teamId);
  if (!team) throw new TeamBlockedError("This team no longer exists.");

  if (team.status !== "ACTIVE") {
    throw new TeamBlockedError("This account is paused. Contact the administrator.");
  }
  if (!team.allowAutomations) {
    throw new TeamBlockedError("Automations are disabled for this account.");
  }
  if ((source === "CRON" || source === "DELAY") && !team.allowScheduling) {
    throw new TeamBlockedError("Scheduled runs are disabled for this account.");
  }
  if (source === "API" && !team.allowApi) {
    throw new TeamBlockedError("API access is disabled for this account.");
  }

  const today = startOfUtcDay();

  if (team.dailyRunLimit !== null) {
    const used = await prisma.run.count({ where: { teamId, createdAt: { gte: today } } });
    if (used >= team.dailyRunLimit) {
      throw new TeamBlockedError(`Daily run limit reached (${team.dailyRunLimit}).`);
    }
  }

  if (source === "API" && team.dailyApiLimit !== null) {
    const used = await prisma.run.count({
      where: { teamId, triggerSource: "API", createdAt: { gte: today } },
    });
    if (used >= team.dailyApiLimit) {
      throw new TeamBlockedError(`Daily API limit reached (${team.dailyApiLimit}).`);
    }
  }
}

export function teamBlockedMessage(error: unknown): string | null {
  return error instanceof TeamBlockedError ? error.message : null;
}

export type TeamFeature = "automations" | "api" | "scheduling" | "recording";

const FEATURE_FIELD: Record<TeamFeature, keyof TeamControls> = {
  automations: "allowAutomations",
  api: "allowApi",
  scheduling: "allowScheduling",
  recording: "allowRecording",
};

const FEATURE_LABEL: Record<TeamFeature, string> = {
  automations: "Automations are",
  api: "API access is",
  scheduling: "Scheduled runs are",
  recording: "Live recording is",
};

export async function assertTeamFeature(teamId: string, feature: TeamFeature): Promise<void> {
  const team = await getTeamControls(teamId);
  if (!team) throw new TeamBlockedError("This team no longer exists.");
  if (team.status !== "ACTIVE") {
    throw new TeamBlockedError("This account is paused. Contact the administrator.");
  }
  if (!team[FEATURE_FIELD[feature]]) {
    throw new TeamBlockedError(`${FEATURE_LABEL[feature]} disabled for this account.`);
  }
}

export async function teamFeatureEnabled(teamId: string, feature: TeamFeature): Promise<boolean> {
  const team = await getTeamControls(teamId);
  return Boolean(team && team.status === "ACTIVE" && team[FEATURE_FIELD[feature]]);
}
