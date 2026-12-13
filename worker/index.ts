import "dotenv/config";
import { resolve } from "node:path";
import { z } from "zod";
import { parseDefinition, validateFieldReferences } from "@shared/definition";
import { configureDatabase, prisma } from "@shared/db";
import { fromJson, toJson } from "@shared/json";
import { ephemeralSecretSchema } from "@shared/queue";
import { redactSecrets } from "@shared/redact";
import { decryptSecret } from "@shared/secrets";
import { sendRunWebhook } from "@shared/webhook";
import { closeSharedBrowser, wipeAllProfiles } from "./browser/launch";
import {
  applyLowPriority,
  claimNextRun,
  queueConfig,
  retryOrFail,
  startHeartbeat,
  sweepStaleRuns,
  type ClaimedRun,
  type QueueConfig,
} from "./queue";
import { distillFromRun } from "../agent/distiller";
import { startRecorderServer, type RecorderServerHandle } from "./recorder/server";
import { runAutomation } from "./runner";
import { startScheduler } from "./scheduler";

const envSchema = z.object({
  WORKER_CONCURRENCY: z.coerce.number().int().positive().default(2),
  WORKER_POLL_MS: z.coerce.number().int().positive().default(1000),
  WORKER_HEADLESS: z.enum(["true", "false"]).default("false"),
  WORKER_SHARED_BROWSER: z.enum(["true", "false"]).default("false"),
  WORKER_BLOCK_ASSETS: z.enum(["true", "false"]).default("true"),
  WORKER_LOW_PRIORITY: z.enum(["true", "false"]).default("false"),
  WORKER_MAX_ATTEMPTS: z.coerce.number().int().positive().default(3),
  WORKER_LEASE_MS: z.coerce.number().int().positive().default(60_000),
  WORKER_HEARTBEAT_MS: z.coerce.number().int().positive().default(20_000),
  RECORDER_PORT: z.coerce.number().int().positive().default(4001),
  RECORDER_MAX_SESSIONS: z.coerce.number().int().positive().default(1),
});

type WorkerConfig = {
  concurrency: number;
  pollMs: number;
  headless: boolean;
  sharedBrowser: boolean;
  blockAssets: boolean;
  recorderPort: number;
  recorderMaxSessions: number;
  queue: QueueConfig;
};

let config: WorkerConfig = {
  concurrency: 2,
  pollMs: 1000,
  headless: false,
  sharedBrowser: false,
  blockAssets: true,
  recorderPort: 4001,
  recorderMaxSessions: 1,
  queue: queueConfig({}),
};
let shuttingDown = false;
let timer: ReturnType<typeof setTimeout> | undefined;
let stopScheduler: (() => void) | undefined;
let recorder: RecorderServerHandle | undefined;
let sweepTick = 0;
const inFlight = new Set<Promise<void>>();
const activeAutomations = new Set<string>();

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function processRun(run: ClaimedRun): Promise<void> {
  const secrets: Record<string, string> = {};
  const stopHeartbeat = startHeartbeat(run.id, config.queue.heartbeatMs);

  try {
    const definition = parseDefinition(run.version.definition);
    const referenceIssues = validateFieldReferences(definition);
    if (referenceIssues.length > 0) {
      throw new Error(referenceIssues.map((issue) => issue.message).join("; "));
    }

    const secretRows = await prisma.secret.findMany({ where: { automationId: run.automationId } });
    for (const row of secretRows) secrets[row.fieldKey] = decryptSecret(row);

    const ephemeralSecrets = run.ephemeralSecrets
      ? z.array(ephemeralSecretSchema).parse(fromJson<unknown>(run.ephemeralSecrets, []))
      : [];
    for (const entry of ephemeralSecrets) secrets[entry.fieldKey] = decryptSecret(entry);

    const inputs = fromJson<Record<string, unknown>>(run.inputs, {});
    const runDir = resolve("data/artifacts", run.id);

    const log = async (level: string, message: string, stepId?: string) => {
      const safeMessage = redactSecrets(message, secrets);
      try {
        await prisma.runLog.create({ data: { runId: run.id, level, message: safeMessage, stepId } });
      } catch (error) {
        console.error(`[worker] could not write log for run ${run.id}: ${errorMessage(error)}`);
      }
      console.log(`[run ${run.id}] [${level}]${stepId ? ` [${stepId}]` : ""} ${safeMessage}`);
    };

    const result = await runAutomation({
      definition,
      inputs,
      secrets,
      runDir,
      headless: config.headless,
      sharedBrowser: config.sharedBrowser,
      blockAssets: config.blockAssets,
      profileKey: run.automationId,
      shouldCancel: async () => {
        const current = await prisma.run.findUnique({ where: { id: run.id }, select: { status: true } });
        return current?.status === "CANCELLED";
      },
      onLog: (entry) => log(entry.level, entry.message, entry.stepId),
    });

    if (result.artifacts.length > 0) {
      await prisma.runArtifact.createMany({
        data: result.artifacts.map((artifact) => ({ runId: run.id, kind: artifact.kind, path: artifact.path })),
      });
    }

    // A successful AI review pass clears the pending flag so it only runs once.
    if (result.status === "SUCCESS" && definition.aiReview?.pending) {
      await prisma.automationVersion
        .update({
          where: { id: run.versionId },
          data: { definition: toJson({ ...definition, aiReview: { pending: false } }) },
        })
        .catch(() => undefined);
    }

    if (result.status === "FAILED") {
      const outcome = await retryOrFail(run, config.queue, result.error ?? "Run failed");
      if (outcome === "retried") {
        console.log(`[worker] run ${run.id} failed, retrying (attempt ${run.attempt + 2}/${config.queue.maxAttempts})`);
        return;
      }
      await prisma.run
        .updateMany({
          where: { id: run.id, status: { not: "CANCELLED" } },
          data: {
            status: "FAILED",
            outputs: toJson(result.outputs),
            meta: toJson(result.meta),
            error: result.error ?? null,
            ephemeralSecrets: null,
            finishedAt: new Date(),
          },
        })
        .catch(() => undefined);
      void sendRunWebhook(run.id);
      return;
    }

    const finished = await prisma.run.updateMany({
      where: { id: run.id, status: { not: "CANCELLED" } },
      data: {
        status: result.status,
        outputs: toJson(result.outputs),
        meta: toJson(result.meta),
        error: result.error ?? null,
        ephemeralSecrets: null,
        finishedAt: new Date(),
      },
    });
    if (finished.count === 0) {
      await prisma.run.update({ where: { id: run.id }, data: { ephemeralSecrets: null } }).catch(() => undefined);
    }

    // After a successful run, learn from it: fold in healed selectors and AI
    // steps, and disable steps that did nothing, so future runs replay only the
    // path that worked (the AI only returns on new instructions/errors).
    if (result.status === "SUCCESS" && result.trace) {
      const distilled = distillFromRun(definition, result.trace);
      if (distilled) {
        try {
          await prisma.$transaction(async (tx) => {
            const latest = await tx.automationVersion.aggregate({
              where: { automationId: run.automationId },
              _max: { versionNumber: true },
            });
            const next = (latest._max.versionNumber ?? 0) + 1;
            const version = await tx.automationVersion.create({
              data: { automationId: run.automationId, versionNumber: next, definition: toJson(distilled.definition) },
            });
            await tx.automation.update({ where: { id: run.automationId }, data: { currentVersionId: version.id } });
          });
          await log("info", `AI learned from this run: ${distilled.changes.join(", ")}`);
        } catch (error) {
          await log("warn", `Could not save learned improvements: ${errorMessage(error)}`);
        }
      }
    }

    console.log(`[worker] run ${run.id} finished with ${result.status}`);
    void sendRunWebhook(run.id);
  } catch (error) {
    const message = redactSecrets(errorMessage(error), secrets);
    await prisma.runLog
      .create({ data: { runId: run.id, level: "error", message } })
      .catch(() => undefined);
    const outcome = await retryOrFail(run, config.queue, message);
    if (outcome === "retried") {
      console.log(`[worker] run ${run.id} crashed, retrying (attempt ${run.attempt + 2}/${config.queue.maxAttempts})`);
    } else {
      console.error(`[worker] run ${run.id} failed: ${message}`);
      void sendRunWebhook(run.id);
    }
  } finally {
    stopHeartbeat();
  }
}

async function poll(): Promise<void> {
  if (shuttingDown) return;

  try {
    sweepTick += 1;
    if (sweepTick % 10 === 0) {
      const recovered = await sweepStaleRuns(config.queue).catch(() => 0);
      if (recovered > 0) console.log(`[worker] recovered ${recovered} stale run(s)`);
    }

    while (!shuttingDown && inFlight.size < config.concurrency) {
      const run = await claimNextRun(config.queue, activeAutomations);
      if (!run) break;

      console.log(`[worker] claimed run ${run.id}`);
      const task = processRun(run)
        .catch((error) => console.error(`[worker] run ${run.id} crashed: ${errorMessage(error)}`))
        .finally(() => {
          activeAutomations.delete(run.automationId);
          inFlight.delete(task);
        });
      inFlight.add(task);
    }
  } catch (error) {
    console.error(`[worker] poll failed: ${errorMessage(error)}`);
  } finally {
    if (!shuttingDown) timer = setTimeout(() => void poll(), config.pollMs);
  }
}

async function shutdown(signal: string): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  if (timer) clearTimeout(timer);
  stopScheduler?.();
  await recorder?.stop().catch((error) => console.error(`[worker] recorder shutdown failed: ${errorMessage(error)}`));

  console.log(`[worker] ${signal} received; waiting for ${inFlight.size} run(s) to stop`);
  const timeout = new Promise<void>((resolve) => setTimeout(resolve, 20000));
  await Promise.race([Promise.allSettled([...inFlight]).then(() => undefined), timeout]);
  await closeSharedBrowser().catch(() => undefined);
  await prisma.$disconnect();
  console.log("[worker] stopped");
  process.exit(0);
}

async function main(): Promise<void> {
  const env = envSchema.parse(process.env);
  config = {
    concurrency: env.WORKER_CONCURRENCY,
    pollMs: env.WORKER_POLL_MS,
    headless: env.WORKER_HEADLESS === "true",
    sharedBrowser: env.WORKER_SHARED_BROWSER === "true",
    blockAssets: env.WORKER_BLOCK_ASSETS === "true",
    recorderPort: env.RECORDER_PORT,
    recorderMaxSessions: env.RECORDER_MAX_SESSIONS,
    queue: queueConfig(process.env),
  };

  await configureDatabase();
  // Ephemeral by default: clear any profiles a previous crash left behind.
  await wipeAllProfiles();
  const recovered = await sweepStaleRuns(config.queue).catch(() => 0);
  if (recovered > 0) console.log(`[worker] recovered ${recovered} stale run(s) at startup`);
  applyLowPriority(config.queue);

  stopScheduler = await startScheduler();

  try {
    recorder = await startRecorderServer({ port: config.recorderPort, maxSessions: config.recorderMaxSessions });
    console.log(`[recorder] listening on http://127.0.0.1:${config.recorderPort}`);
  } catch (error) {
    console.error(`[recorder] unavailable: ${errorMessage(error)}`);
  }

  console.log(
    `[worker] started: concurrency=${config.concurrency}, poll=${config.pollMs}ms, headless=${config.headless}, sharedBrowser=${config.sharedBrowser}`,
  );
  void poll();
}

process.on("SIGINT", () => void shutdown("SIGINT"));
process.on("SIGTERM", () => void shutdown("SIGTERM"));

main().catch(async (error) => {
  console.error(`[worker] failed to start: ${errorMessage(error)}`);
  await prisma.$disconnect().catch(() => undefined);
  process.exit(1);
});