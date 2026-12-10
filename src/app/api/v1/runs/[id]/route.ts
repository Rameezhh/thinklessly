import { NextResponse } from "next/server";
import { z } from "zod";
import { authenticateApiKey } from "@/lib/api-auth";
import { findApiRun, serializeRun, waitForRun } from "@/lib/api-run";

function json(data: unknown, status = 200, headers: Record<string, string> = {}) {
  return NextResponse.json(data, { status, headers: { "Cache-Control": "no-store", ...headers } });
}

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const auth = await authenticateApiKey(request);
  if (!auth.ok) {
    const headers: Record<string, string> = {};
    if (auth.status === 401) headers["WWW-Authenticate"] = "Bearer";
    if (auth.retryAfterSeconds) headers["Retry-After"] = String(auth.retryAfterSeconds);
    return json({ error: auth.error }, auth.status, headers);
  }

  const { id } = await params;
  const runId = z.string().min(1).safeParse(id);
  if (!runId.success) return json({ error: "Invalid run id." }, 400);

  const rawWait = new URL(request.url).searchParams.get("wait");
  const parsedWait = z.coerce.number().int().min(0).max(30).safeParse(rawWait ?? 0);
  if (!parsedWait.success) return json({ error: "wait must be an integer between 0 and 30." }, 400);

  const run =
    parsedWait.data > 0
      ? await waitForRun(auth.teamId, runId.data, parsedWait.data)
      : await findApiRun(auth.teamId, runId.data);

  if (!run) return json({ error: "Run not found." }, 404);
  return json({ run: serializeRun(run) });
}
