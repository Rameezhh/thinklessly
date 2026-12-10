import { describe, expect, it } from "vitest";
import { intentSpecSchema } from "./intent-spec";

const source = { selectors: [{ kind: "css", value: "#orders" }], alternates: [] };

describe("IntentSpec", () => {
  it("parses fetch_latest with defaults", () => {
    const parsed = intentSpecSchema.parse({ type: "fetch_latest", source });
    if (parsed.type !== "fetch_latest") throw new Error("wrong type");
    expect(parsed.limit).toBe(100);
    expect(parsed.pagination.mode).toBe("none");
    expect(parsed.filters).toEqual([]);
    expect(parsed.output_schema).toEqual({});
  });

  it("parses fetch_filtered filters", () => {
    const parsed = intentSpecSchema.parse({
      type: "fetch_filtered",
      source,
      filters: [{ field: "status", op: "equals", value: "fulfilled" }],
      pagination: { mode: "next_button", max_pages: 3 },
    });
    if (parsed.type !== "fetch_filtered") throw new Error("wrong type");
    expect(parsed.filters[0]?.op).toBe("equals");
    expect(parsed.pagination.max_pages).toBe(3);
  });

  it("rejects an unknown filter operator", () => {
    const result = intentSpecSchema.safeParse({
      type: "fetch_data",
      source,
      filters: [{ field: "x", op: "approx", value: 1 }],
    });
    expect(result.success).toBe(false);
  });

  it("parses upload and verify intents", () => {
    expect(intentSpecSchema.parse({ type: "upload", target: source.selectors, fileRef: "upload-123" }).type).toBe("upload");
    expect(intentSpecSchema.parse({ type: "verify", kind: "url", value: "/orders" }).type).toBe("verify");
  });
});