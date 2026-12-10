import "dotenv/config";

const BASE = process.env.LOADTEST_BASE_URL?.replace(/\/+$/, "") ?? "";
const KEY = process.env.LOADTEST_API_KEY ?? "";
const AUTOMATION = process.env.LOADTEST_AUTOMATION_ID ?? "";
const JOBS = Number.parseInt(process.env.LOADTEST_JOBS ?? "50", 10);
const TIMEOUT_MS = Number.parseInt(process.env.LOADTEST_TIMEOUT_MS ?? "180000", 10);

type Run = { id: string; status: string; startedAt?: string | null; finishedAt?: string | null };

function usage(): never {
  console.error(
    "Usage: LOADTEST_BASE_URL=https://host LOADTEST_API_KEY=wtm_... LOADTEST_AUTOMATION_ID=... pnpm tsx scripts/loadtest.ts",
  );
  process.exit(2);
}

async function submit(index: number): Promise<{ status: number; runId?: string; retryAfter?: string }> {
  const response = await fetch(`${BASE}/api/v1/automations/${AUTOMATION}/runs`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${KEY}`,
      "content-type": "application/json",
      "idempotency-key": `loadtest-${Date.now()}-${index}`,
    },
    body: JSON.stringify({ inputs: {} }),
  });
  const retryAfter = response.headers.get("retry-after") ?? undefined;
  if (response.status === 202 || response.status === 200) {
    const data = (await response.json()) as { jobId?: string; run?: { id: string } };
    return { status: response.status, runId: data.jobId ?? data.run?.id, retryAfter };
  }
  return { status: response.status, retryAfter };
}

async function poll(runId: string): Promise<Run | null> {
  const response = await fetch(`${BASE}/api/v1/jobs/${runId}`, {
    headers: { authorization: `Bearer ${KEY}` },
  });
  if (!response.ok) return null;
  const data = (await response.json()) as { job?: Run };
  return data.job ?? null;
}

function p95(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((left, right) => left - right);
  return sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * 0.95) - 1)] ?? null;
}

async function main() {
  if (!BASE || !KEY || !AUTOMATION) usage();

  const responses = await Promise.all(Array.from({ length: JOBS }, (_, index) => submit(index)));
  const accepted = responses.filter((item) => item.runId).length;
  const rateLimited = responses.filter((item) => item.status === 429).length;
  const failed = responses.filter((item) => !item.runId && item.status !== 429).length;

  const healthLatencies: number[] = [];
  const healthTimer = setInterval(() => {
    const started = Date.now();
    void fetch(`${BASE}/api/health`)
      .then((response) => response.json())
      .then(() => healthLatencies.push(Date.now() - started))
      .catch(() => undefined);
  }, 500);

  const started = Date.now();
  const ids = responses.map((item) => item.runId).filter((id): id is string => Boolean(id));
  const finished = new Map<string, Run>();
  while (Date.now() - started < TIMEOUT_MS && finished.size < ids.length) {
    for (const id of ids) {
      if (finished.has(id)) continue;
      const run = await poll(id).catch(() => null);
      if (run && ["SUCCESS", "FAILED", "CANCELLED", "NEEDS_HUMAN"].includes(run.status)) finished.set(id, run);
    }
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
  if (healthTimer) clearInterval(healthTimer);

  const runs = [...finished.values()];
  const byStart = runs
    .filter((run) => run.startedAt)
    .sort((left, right) => String(left.startedAt).localeCompare(String(right.startedAt)))
    .map((run) => run.id);

  console.log(
    JSON.stringify(
      {
        jobs: JOBS,
        accepted,
        rateLimited,
        failed,
        drained: finished.size,
        drainMs: Date.now() - started,
        success: runs.filter((run) => run.status === "SUCCESS").length,
        failedRuns: runs.filter((run) => run.status === "FAILED").length,
        queueOrderRespected: byStart.length === runs.length,
        healthLatencyP95Ms: p95(healthLatencies),
        healthSamples: healthLatencies.length,
      },
      null,
      2,
    ),
  );
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});