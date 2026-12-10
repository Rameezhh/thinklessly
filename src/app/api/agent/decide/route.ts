import { NextResponse } from "next/server";
import { agentConfig } from "@shared/agent-config";
import { createAgentClient } from "@agent/index";
import { decide } from "@agent/decide";
import { logAgentDecision } from "@agent/log";
import { decideBodySchema } from "@agent/schemas";
import { authenticateAgentRequest } from "@/lib/agent-auth";

const MAX_BODY_CHARS = 200_000;

function json(data: unknown, status = 200) {
  return NextResponse.json(data, { status, headers: { "Cache-Control": "no-store" } });
}

export async function POST(request: Request) {
  const auth = await authenticateAgentRequest();
  if (!auth.ok) return json({ error: auth.error }, auth.status);

  let text: string;
  try {
    text = await request.text();
  } catch {
    return json({ error: "Could not read the request body." }, 400);
  }
  if (text.length > MAX_BODY_CHARS) return json({ error: "Request body is too large." }, 413);

  let payload: unknown;
  try {
    payload = JSON.parse(text);
  } catch {
    return json({ error: "Request body must be valid JSON." }, 400);
  }
  const parsed = decideBodySchema.safeParse(payload);
  if (!parsed.success) return json({ error: parsed.error.issues[0]?.message ?? "Invalid request." }, 400);

  const config = agentConfig();
  const client = createAgentClient(config);
  const started = Date.now();

  try {
    const decision = await decide(client, {
      goal: parsed.data.goal,
      prune: parsed.data.prune,
      history: parsed.data.history,
      priority: "live",
      timeoutMs: config.callTimeoutMs,
    });
    await logAgentDecision({
      sessionId: parsed.data.sessionId,
      step: parsed.data.history.length + 1,
      maskedElements: parsed.data.prune.elements,
      goal: parsed.data.goal,
      action: decision.action,
      element: decision.element,
      value: decision.value,
      reason: decision.reason,
      layer: "llm",
      verified: false,
      latencyMs: Date.now() - started,
    });
    return json({ decision });
  } catch (error) {
    const message = error instanceof Error ? error.message : "The model call failed.";
    return json({ error: message }, 502);
  }
}