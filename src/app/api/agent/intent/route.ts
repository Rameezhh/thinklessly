import { NextResponse } from "next/server";
import { agentConfig } from "@shared/agent-config";
import { createAgentClient } from "@agent/index";
import { inferIntentRules, refineIntentWithLlm } from "@agent/intent-infer";
import { logAgentDecision } from "@agent/log";
import { intentBodySchema } from "@agent/schemas";
import { authenticateAgentRequest } from "@/lib/agent-auth";

const MAX_BODY_CHARS = 200_000;

function json(data: unknown, status = 200) {
  return NextResponse.json(data, { status, headers: { "Cache-Control": "no-store" } });
}

/**
 * Converts a plain-language goal plus a pruned page into an IntentSpec. Rules run
 * first; the LLM is only consulted for ambiguous filters/sort. The client must
 * show the summary and get confirmation before saving anything.
 */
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
  const parsed = intentBodySchema.safeParse(payload);
  if (!parsed.success) return json({ error: parsed.error.issues[0]?.message ?? "Invalid request." }, 400);

  const base = inferIntentRules(parsed.data.goal, parsed.data.prune, {
    network: parsed.data.network,
  });
  if (!base) {
    return json({ error: "No table or list was found to infer an intent from." }, 422);
  }

  const config = agentConfig();
  const started = Date.now();
  let result = base;
  let layer = "rules";
  const ambiguous = base.needsReview || (base.intent.type === "fetch_filtered" && base.intent.filters.length === 0);
  if (ambiguous && config.enabled) {
    // Only reach for the model when it is actually running, so a missing local
    // server never stalls the live panel waiting on a timeout.
    const client = createAgentClient(config);
    const health = await client.health().catch(() => ({ ok: false, latencyMs: 0 }));
    if (health.ok) {
      const refined = await refineIntentWithLlm(
        client,
        parsed.data.goal,
        parsed.data.prune,
        base,
        config.callTimeoutMs,
      );
      if (refined !== base) {
        result = refined;
        layer = "llm";
      }
    }
  }

  await logAgentDecision({
    sessionId: parsed.data.sessionId,
    step: 0,
    maskedElements: parsed.data.prune.elements,
    goal: parsed.data.goal,
    intentSpec: result.intent,
    action: "intent",
    layer,
    verified: false,
    latencyMs: Date.now() - started,
  });

  return json({
    intent: result.intent,
    summary: result.summary,
    matchedValues: result.matchedValues,
    needsReview: result.needsReview,
    confidence: result.confidence,
    field: result.field,
    layer,
  });
}