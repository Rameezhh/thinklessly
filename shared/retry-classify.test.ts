import { describe, expect, it } from "vitest";
import { classifyRunError } from "./retry-classify";
describe("retry classify", () => {
  it("deterministic selector/login not retried", () => {
    expect(classifyRunError("selector not found: sales-nav")).toBe("deterministic");
    expect(classifyRunError("login did not complete")).toBe("deterministic");
  });
  it("transient retried", () => {
    expect(classifyRunError("network timeout")).toBe("retryable");
    expect(classifyRunError("503 temporarily unavailable")).toBe("retryable");
  });
});
