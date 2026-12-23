import { setPriority } from "node:os";
import { prisma } from "@shared/db";
import { isRetryableError } from "@shared/retry-classify";

export type QueueConfig = {
  maxAttempts: number;
  leaseMs: number;
  heartbeatMs: number;
  perUserRunning: number;
  perUserQueued: number;
  lowPriority: boolean;
};

function int(value: string | undefined, fallback: number): number {
  const parsed = Number.parseInt(value ?? "", 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

export function queueConfig(env: Record<string, string | undefined>): QueueConfig {
  return {
    maxAttempts: int(env.WORKER_MAX_ATTEMPTS, 3),
    leaseMs: int(env.WORKER_LEASE_MS, 60_000),
    heartbeatMs: int(env.WORKER_HEARTBEAT_MS, 20_000),
    perUserRunning: int(env.PER_USER_RUNNING, 1),
    perUserQueued: int(env.PER_USER_QUEUED, 5),
    lowPriority: env.WORKER_LOW_PRIORITY === "true",
  };
}

/** Lowers the worker's CPU priority so live sessions stay responsive. */
export function applyLowPriority(config: QueueConfig): void {
  if (!config.lowPriority || process.platform === "win32") return;
  try {
    setPriority(0, 10);
  } catch {
    // Permission may be denied in containers; not fatal.
  }
}

export type ClaimedRun = NonNullable<Awaited<ReturnType<typeof claimNextRun>>>;

/**
 * Claims the highest-priority eligible run. Skips automations already running in
 * this process and teams already at their running limit. The claim is still an
 * atomic `updateMany(QUEUED -> RUNNING)` so two workers can never take one run.
 */
export async function claimNextRun(config: QueueConfig, activeAutomations: Set<string>) {
  const candidates = await prisma.run.findMany({
    where: { status: "QUEUED", scheduledAt: { lte: new Date() } },
    orderBy: [{ priority: "desc" }, { scheduledAt: "asc" }],
    take: 25,
    select: { id: true, automationId: true, teamId: true },
  });

  const runningByTeam = new Map<string, number>();

  for (const candidate of candidates) {
    if (activeAutomations.has(candidate.automationId)) continue;

    let running = runningByTeam.get(candidate.teamId);
    if (running === undefined) {
      running = await prisma.run.count({ where: { teamId: candidate.teamId, status: "RUNNING" } });
      runningByTeam.set(candidate.teamId, running);
    }
    if (running >= config.perUserRunning) continue;

    const now = new Date();
    const claimed = await prisma.run.updateMany({
      where: { id: candidate.id, status: "QUEUED" },
      data: { status: "RUNNING", startedAt: now, leaseAt: now },
    });
    if (claimed.count === 0) continue;

    activeAutomations.add(candidate.automationId);
    runningByTeam.set(candidate.teamId, running + 1);
    try {
      const run = await prisma.run.findUnique({ where: { id: candidate.id }, include: { version: true } });
      if (!run) {
        activeAutomations.delete(candidate.automationId);
        continue;
      }
      return run;
    } catch (error) {
      activeAutomations.delete(candidate.automationId);
      throw error;
    }
  }

  return null;
}

export function startHeartbeat(runId: string, intervalMs: number): () => void {
  const timer = setInterval(() => {
    void prisma.run
      .updateMany({ where: { id: runId, status: "RUNNING" }, data: { leaseAt: new Date() } })
      .catch(() => undefined);
  }, intervalMs);
  timer.unref?.();
  return () => clearInterval(timer);
}

function backoffMs(attempt: number): number {
  return Math.min(30_000, 1000 * 2 ** Math.max(0, attempt));
}

/** Requeues a failed attempt with exponential backoff, or fails it for good. */
export async function retryOrFail(
  run: { id: string; attempt: number },
  config: QueueConfig,
  reason: string,
): Promise<"retried" | "failed"> {
  if (isRetryableError(reason) && run.attempt + 1 < config.maxAttempts) {
    const updated = await prisma.run.updateMany({
      where: { id: run.id, status: "RUNNING" },
      data: {
        status: "QUEUED",
        attempt: run.attempt + 1,
        scheduledAt: new Date(Date.now() + backoffMs(run.attempt)),
        startedAt: null,
        leaseAt: null,
        error: null,
      },
    });
    return updated.count > 0 ? "retried" : "failed";
  }

  await prisma.run
    .updateMany({
      where: { id: run.id },
      data: { status: "FAILED", error: reason, ephemeralSecrets: null, finishedAt: new Date(), leaseAt: null },
    })
    .catch(() => undefined);
  return "failed";
}

/**
 * Re-queues (or finally fails) runs whose lease expired because a worker died.
 * Only stale leases are touched, so a healthy in-flight run is never disturbed.
 */
export async function sweepStaleRuns(config: QueueConfig): Promise<number> {
  const cutoff = new Date(Date.now() - config.leaseMs);
  const stale = await prisma.run.findMany({
    where: {
      status: "RUNNING",
      OR: [{ leaseAt: null }, { leaseAt: { lt: cutoff } }],
    },
    select: { id: true, attempt: true },
    take: 50,
  });

  for (const run of stale) {
    if (run.attempt + 1 < config.maxAttempts) {
      await prisma.run
        .updateMany({
          where: { id: run.id, status: "RUNNING" },
          data: {
            status: "QUEUED",
            attempt: run.attempt + 1,
            scheduledAt: new Date(),
            startedAt: null,
            leaseAt: null,
          },
        })
        .catch(() => undefined);
    } else {
      await prisma.run
        .updateMany({
          where: { id: run.id, status: "RUNNING" },
          data: {
            status: "FAILED",
            error: "worker restarted (retries exhausted)",
            ephemeralSecrets: null,
            finishedAt: new Date(),
            leaseAt: null,
          },
        })
        .catch(() => undefined);
    }
  }

  return stale.length;
}