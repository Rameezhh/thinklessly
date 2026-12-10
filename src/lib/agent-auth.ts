import { agentConfig } from "@shared/agent-config";
import { prisma } from "@shared/db";
import { getSession } from "./session";

export type AgentAuth =
  | { ok: true; teamId: string; userId: string }
  | { ok: false; status: 401 | 403 | 404; error: string };

/** Session + feature gate for agent HTTP routes (cookies, not API keys). */
export async function authenticateAgentRequest(): Promise<AgentAuth> {
  if (!agentConfig().enabled) {
    return { ok: false, status: 404, error: "The agent is disabled." };
  }

  const session = await getSession();
  if (!session) return { ok: false, status: 401, error: "Sign in required." };

  const membership = await prisma.membership.findFirst({
    where: { userId: session.userId, teamId: session.teamId },
    select: {
      role: true,
      team: { select: { status: true, allowRecording: true, allowAutomations: true } },
    },
  });
  if (!membership) return { ok: false, status: 403, error: "You do not have access to this team." };
  if (membership.team.status !== "ACTIVE") return { ok: false, status: 403, error: "This account is paused." };
  if (!membership.team.allowRecording || !membership.team.allowAutomations) {
    return { ok: false, status: 403, error: "Recording/automations are disabled for this account." };
  }

  return { ok: true, teamId: session.teamId, userId: session.userId };
}