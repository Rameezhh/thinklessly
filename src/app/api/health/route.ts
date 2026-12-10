import { NextResponse } from "next/server";
import { freemem, totalmem } from "node:os";
import { agentConfig } from "@shared/agent-config";
import { prisma } from "@shared/db";
import { createAgentClient } from "@agent/index";

function percentile(values: number[], p: number): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((left, right) => left - right);
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[index] ?? null;
}

async function liveSessionCount(): Promise<number | null> {
  try {
    const response = await fetch("http://127.0.0.1:4001/health", { signal: AbortSignal.timeout(800) });
    if (!response.ok) return null;
    const data = (await response.json()) as { activeSessions?: number };
    return typeof data.activeSessions === "number" ? data.activeSessions : null;
  } catch {
    return null;
  }
}

export async function GET() {
  const [queued, running, recentRuns, decisions, liveSessions] = await Promise.all([
    prisma.run.count({ where: { status: "QUEUED" } }).catch(() => -1),
    prisma.run.count({ where: { status: "RUNNING" } }).catch(() => -1),
    prisma.run
      .findMany({
        where: { finishedAt: { not: null }, createdAt: { gte: new Date(Date.now() - 24 * 60 * 60 * 1000) } },
        select: { status: true },
        take: 1000,
      })
      .catch(() => []),
    prisma.agentDecision
      .findMany({
        select: { latencyMs: true, layer: true, verified: true },
        orderBy: { createdAt: "desc" },
        take: 200,
      })
      .catch(() => []),
    liveSessionCount(),
  ]);

  const succ = recentRuns.filter((run) => run.status === "SUCCESS").length;
  const total = recentRuns.length;
  const latencies = decisions.map((decision) => decision.latencyMs);
  const byLayer: Record<string, { total: number; verified: number }> = {};
  for (const decision of decisions) {
    const entry = byLayer[decision.layer] ?? { total: 0, verified: 0 };
    entry.total += 1;
    if (decision.verified) entry.verified += 1;
    byLayer[decision.layer] = entry;
  }

  const config = agentConfig();
  const model = config.enabled
    ? await createAgentClient(config).health().catch(() => ({ ok: false, latencyMs: 0 }))
    : { ok: false, latencyMs: 0 };

  return NextResponse.json(
    {
      ok: true,
      liveSessions,
      activeRuns: running,
      queue: { queued },
      successRate24h: total > 0 ? Number((succ / total).toFixed(3)) : null,
      model: { enabled: config.enabled, ok: model.ok, latencyMs: model.latencyMs },
      agent: {
        decisions: decisions.length,
        latencyP50: percentile(latencies, 50),
        latencyP95: percentile(latencies, 95),
        successByLayer: Object.fromEntries(
          Object.entries(byLayer).map(([layer, stats]) => [
            layer,
            Number((stats.verified / Math.max(1, stats.total)).toFixed(3)),
          ]),
        ),
      },
      memory: {
        freeMb: Math.round(freemem() / 1024 / 1024),
        totalMb: Math.round(totalmem() / 1024 / 1024),
      },
    },
    { headers: { "Cache-Control": "no-store" } },
  );
}