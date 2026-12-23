export type RunMetric = { status: string; createdAt: Date; startedAt?: Date|null; finishedAt?: Date|null; error?: string|null };
export function percentile(values: number[], p: number): number|null {
  if (!values.length) return null;
  const sorted = [...values].sort((a,b)=>a-b);
  return sorted[Math.min(sorted.length-1, Math.ceil(p/100*sorted.length)-1)] ?? null;
}
export function runMetrics(runs: RunMetric[], now = new Date()) {
  const window = (days: number) => {
    const cutoff = now.getTime() - days*86400000;
    const finished = runs.filter(r => r.createdAt.getTime()>=cutoff && (r.status==="SUCCESS"||r.status==="FAILED"));
    const ok = finished.filter(r=>r.status==="SUCCESS").length;
    return { total: finished.length, succeeded: ok, rate: finished.length ? Math.round(ok/finished.length*100) : null };
  };
  const durations = runs.filter(r=>r.startedAt&&r.finishedAt).map(r=>r.finishedAt!.getTime()-r.startedAt!.getTime());
  const failures: Record<string,number> = {};
  for (const r of runs) if (r.status==="FAILED") { const k=(r.error??"unknown").slice(0,80); failures[k]=(failures[k]??0)+1; }
  return { last7: window(7), last30: window(30), p50DurationMs: percentile(durations,50), p95DurationMs: percentile(durations,95), failures };
}

export function sinceDays(days:number){return new Date(Date.now()-days*86400000);}
