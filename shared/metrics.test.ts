import { describe, expect, it } from "vitest";
import { runMetrics } from "./metrics";
describe("metrics", () => {
  it("truthful windows exclude queued/running", () => {
    const now = new Date("2026-12-23T00:00:00Z");
    const m = runMetrics([
      {status:"SUCCESS",createdAt:now,startedAt:now,finishedAt:new Date(now.getTime()+1000)},
      {status:"FAILED",createdAt:now,error:"selector not found"},
      {status:"QUEUED",createdAt:now},
    ], now);
    expect(m.last7).toEqual({total:2,succeeded:1,rate:50});
    expect(m.p50DurationMs).toBe(1000);
  });
});
