import type { Page } from "playwright";
import { settleAfterAction } from "../worker/runner/settle";
import { extractStructured } from "../worker/runner/structured";
import { tableToExtractField } from "./table-detector";
import type { Decision, PruneResult } from "./types";

export type ExecutionResult = { ok: true; outputs?: Record<string, unknown> } | { ok: false; error: string };

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Validates a numbered decision, runs it with Playwright, then settles. */
export async function executeDecision(
  page: Page,
  decision: Decision,
  prune: PruneResult,
  timeoutMs: number,
): Promise<ExecutionResult> {
  if (decision.action === "done" || decision.action === "fail") return { ok: true };
  if (page.isClosed()) return { ok: false, error: "The page is closed." };

  const element = decision.element
    ? prune.elements.find((entry) => entry.index === decision.element)
    : undefined;
  if (decision.element !== undefined && !element) {
    return { ok: false, error: `Model referenced element ${decision.element}, which is not on the page.` };
  }
  if (decision.action !== "wait" && decision.action !== "scroll" && !element) {
    return { ok: false, error: `Action "${decision.action}" needs an element.` };
  }

  const locator = element ? page.locator(element.path).first() : undefined;

  try {
    switch (decision.action) {
      case "click":
        await locator!.click({ timeout: timeoutMs });
        await settleAfterAction(page, timeoutMs);
        return { ok: true };
      case "type":
        await locator!.fill(decision.value ?? "", { timeout: timeoutMs });
        await settleAfterAction(page, timeoutMs);
        return { ok: true };
      case "select": {
        // A list/tile row may be described as an option; "selecting" it means
        // clicking it. Only real <select> elements use selectOption.
        if (element && element.tag !== "select") {
          await locator!.click({ timeout: timeoutMs });
        } else {
          await locator!.selectOption(decision.value ?? "", { timeout: timeoutMs });
        }
        await settleAfterAction(page, timeoutMs);
        return { ok: true };
      }
      case "upload":
        if (!decision.value) return { ok: false, error: "Upload requires a file reference." };
        await locator!.setInputFiles(decision.value, { timeout: timeoutMs });
        await settleAfterAction(page, timeoutMs);
        return { ok: true };
      case "press":
        await locator!.press(decision.value ?? "Enter", { timeout: timeoutMs });
        await settleAfterAction(page, timeoutMs);
        return { ok: true };
      case "hover":
        await locator!.hover({ timeout: timeoutMs });
        return { ok: true };
      case "wait":
        await page.waitForTimeout(Math.min(timeoutMs, 1000));
        return { ok: true };
      case "scroll":
        await locator!.scrollIntoViewIfNeeded({ timeout: timeoutMs });
        return { ok: true };
      case "extract": {
        const table =
          prune.tables.find((entry) => entry.path === element?.path) ?? prune.tables[0] ?? null;
        if (!table) return { ok: false, error: "No extractable table was detected." };
        const root = tableToExtractField(table);
        const container = page.locator(table.path).first();
        const value = await extractStructured(container, root, { maxItems: 2000 });
        return { ok: true, outputs: { [root.key]: value } };
      }
    }
  } catch (error) {
    return { ok: false, error: message(error) };
  }
}