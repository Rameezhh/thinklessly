import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
describe("canonical app url", () => {
  it("UI examples do not use dead/local hosts", () => {
    for (const f of ["src/components/automations/payload-panel.tsx","src/components/marketing/developers.tsx"]) {
      const s = readFileSync(f, "utf8");
      expect(s).not.toContain("localhost:3000");
      expect(s).not.toContain("app.thinklessly.com");
    }
  });
  it("live links do not autostart", () => {
    for (const f of ["src/app/dashboard/automations/[id]/page.tsx","src/components/runs/run-actions.tsx"]) {
      expect(readFileSync(f, "utf8")).not.toContain("autostart=1");
    }
  });
});
