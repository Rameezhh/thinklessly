import { describe, expect, it } from "vitest";
import { isSensitiveField, isSensitiveLabel } from "./sensitive";
describe("sensitive", () => {
  it("classifies OTP/password/token", () => {
    expect(isSensitiveLabel("OTP digit 1")).toBe(true);
    expect(isSensitiveLabel("verification_code")).toBe(true);
    expect(isSensitiveField({ key: "city", label: "City", type: "text" })).toBe(false);
    expect(isSensitiveField({ key: "x", type: "password" })).toBe(true);
  });
});
