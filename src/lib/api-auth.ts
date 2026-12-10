import { prisma } from "@shared/db";
import { getTeamControls } from "@shared/team-limits";
import { hashApiKey } from "./api-keys";
import { takeToken } from "./rate-limit";

export type ApiAuth =
  | { ok: true; apiKeyId: string; teamId: string }
  | { ok: false; status: 401 | 403 | 429; error: string; retryAfterSeconds?: number };

export async function authenticateApiKey(request: Request): Promise<ApiAuth> {
  const authorization = request.headers.get("authorization");
  const apiKeyHeader = request.headers.get("x-api-key");
  const key = authorization?.toLowerCase().startsWith("bearer ")
    ? authorization.slice(7).trim()
    : apiKeyHeader?.trim();

  if (!key || !key.startsWith("wtm_") || key.length > 200) {
    return { ok: false, status: 401, error: "Missing or invalid API key." };
  }

  const row = await prisma.apiKey.findUnique({
    where: { keyHash: hashApiKey(key) },
    select: { id: true, teamId: true, revokedAt: true },
  });
  if (!row || row.revokedAt) {
    return { ok: false, status: 401, error: "Missing or invalid API key." };
  }

  const team = await getTeamControls(row.teamId);
  if (!team) {
    return { ok: false, status: 403, error: "This team no longer exists." };
  }
  if (team.status !== "ACTIVE") {
    return { ok: false, status: 403, error: "This account is paused." };
  }
  if (!team.allowApi) {
    return { ok: false, status: 403, error: "API access is disabled for this account." };
  }

  const limit = takeToken(row.id);
  if (!limit.ok) {
    return {
      ok: false,
      status: 429,
      error: "API rate limit exceeded.",
      retryAfterSeconds: limit.retryAfterSeconds,
    };
  }

  await prisma.apiKey
    .update({ where: { id: row.id }, data: { lastUsedAt: new Date() } })
    .catch(() => undefined);

  return { ok: true, apiKeyId: row.id, teamId: row.teamId };
}
