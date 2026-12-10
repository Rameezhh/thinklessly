import { mkdir, stat } from "node:fs/promises";
import { join } from "node:path";
import type { Locator } from "playwright";
import type { CheckValue, FillValue, Selector, SelectValue, Step } from "@shared/definition";
import { agentConfig } from "@shared/agent-config";
import { metaForValue } from "@shared/normalize";
import { createAgentClient, runGoal } from "../../agent/index";
import { runIntent } from "../../agent/intent-runner";
import { resolveLocator } from "./selectors";
import { settleAfterAction, settleAfterNavigation, settleBeforeExtract } from "./settle";
import { extractStructured } from "./structured";
import { runApiExtract } from "./api";
import { blockedFromStatus, detectBlocked, type BlockedInfo } from "./blocked";
import type { StepContext } from "./types";

export type StepOutcome = { blocked?: BlockedInfo };

const hasOwn = (value: object, key: string) => Object.prototype.hasOwnProperty.call(value, key);

export function resolveInputValue(key: string, ctx: StepContext): { value: string; secret: boolean } {
  const field = ctx.definition.fields.find((item) => item.key === key);

  if (hasOwn(ctx.secrets, key)) {
    return { value: String(ctx.secrets[key] ?? ""), secret: true };
  }
  if (hasOwn(ctx.inputs, key)) {
    const raw = ctx.inputs[key];
    if (raw !== "" && raw !== null && raw !== undefined) {
      return { value: String(raw), secret: field?.secret ?? false };
    }
  }
  if (field?.defaultValue !== undefined) {
    return { value: String(field.defaultValue), secret: field.secret };
  }
  if (field?.required) {
    throw new Error(`Missing required input "${key}"`);
  }
  return { value: "", secret: field?.secret ?? false };
}

function resolveTextValue(value: FillValue | SelectValue | string, ctx: StepContext): string {
  if (typeof value === "string") return value;
  if (value.mode === "literal") return value.text;
  return resolveInputValue(value.key, ctx).value;
}

function resolveCheckedValue(value: CheckValue, ctx: StepContext): boolean {
  if (typeof value === "boolean") return value;
  const raw = resolveInputValue(value.key, ctx).value.toLowerCase();
  return raw === "true" || raw === "on" || raw === "1" || raw === "yes";
}

async function readText(locator: Locator): Promise<string> {
  const inner = await locator.innerText({ timeout: 5000 }).catch(() => "");
  if (inner) return inner;
  return (await locator.textContent({ timeout: 5000 })) ?? "";
}

const EMPTY_TEXT = /^(n\/a|na|none|-|—|no data|no results|no records|no items|nothing here|loading|loading\.\.\.)$/i;

/**
 * Detects a captured value that is only a loading/empty placeholder so the
 * extract step can wait for real data instead of saving "No data" forever.
 */
function looksEmptyExtract(value: unknown): boolean {
  if (value === null || value === undefined) return true;
  if (typeof value === "string") {
    const text = value.replace(/\s+/g, " ").trim();
    return text.length === 0 || EMPTY_TEXT.test(text);
  }
  if (Array.isArray(value)) {
    const meaningful = value.filter((item) => !looksEmptyExtract(item));
    return meaningful.length === 0;
  }
  if (typeof value === "object") {
    return Object.values(value as Record<string, unknown>).every(looksEmptyExtract);
  }
  return false;
}

/** Re-reads until real content appears or the deadline passes. */
async function extractWhenReady<T>(read: () => Promise<T>, timeoutMs: number): Promise<T> {
  let value = await read();
  const deadline = Date.now() + Math.min(timeoutMs, 6000);
  while (looksEmptyExtract(value) && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 300));
    value = await read().catch(() => value);
  }
  return value;
}

export async function executeStep(step: Step, ctx: StepContext): Promise<StepOutcome> {
  const page = ctx.page;
  const log = (level: "info" | "warn" | "error", message: string) => ctx.log(level, message, step.id);
  const resolve = (selectors: Selector[]) =>
    resolveLocator(
      page,
      selectors,
      ctx.timeout,
      (entry) => ctx.log(entry.level, entry.message, entry.stepId ?? step.id),
      step.id,
      step,
      { requireVisible: step.type !== "upload" },
    );

  switch (step.type) {
    case "goto": {
      const response = await page.goto(step.url, { waitUntil: "domcontentloaded", timeout: ctx.timeout });
      await settleAfterNavigation(page, ctx.timeout);
      await log("info", `Navigated to ${step.url}`);
      const statusReason = blockedFromStatus(response?.status());
      if (statusReason) return { blocked: { blocked: true, reason: statusReason } };
      return { blocked: await detectBlocked(page) };
    }

    case "click": {
      const { locator, selector } = await resolve(step.selectors);
      try {
        await locator.click({ timeout: ctx.timeout });
      } catch (error) {
        await locator.scrollIntoViewIfNeeded({ timeout: 2000 }).catch(() => undefined);
        await locator.click({ timeout: 3000, force: true }).catch(() => {
          throw error;
        });
        await log("warn", "Click needed a forced retry because the element was intercepted");
      }
      await log("info", `Clicked using ${selector.kind} selector`);
      await settleAfterAction(page, ctx.timeout);
      return { blocked: await detectBlocked(page) };
    }

    case "fill": {
      const { locator } = await resolve(step.selectors);
      if (step.value.mode === "literal") {
        await locator.fill(step.value.text, { timeout: ctx.timeout });
        await log("info", "Filled literal value");
      } else {
        const { value, secret } = resolveInputValue(step.value.key, ctx);
        await locator.fill(value, { timeout: ctx.timeout });
        await log("info", `Filled field "${step.value.key}" with ${secret ? "***" : "input value"}`);
      }
      break;
    }

    case "select": {
      const { locator } = await resolve(step.selectors);
      const value = resolveTextValue(step.value, ctx);
      await locator.selectOption(value, { timeout: ctx.timeout });
      await log("info", "Selected option");
      break;
    }

    case "check": {
      const { locator } = await resolve(step.selectors);
      const checked = resolveCheckedValue(step.checked, ctx);
      if (checked) {
        await locator.check({ timeout: ctx.timeout });
      } else {
        await locator.uncheck({ timeout: ctx.timeout });
      }
      await log("info", `Checkbox set to ${checked}`);
      break;
    }

    case "upload": {
      const { locator } = await resolve(step.selectors);
      const raw = ctx.inputs[step.fieldKey];
      if (typeof raw !== "string" || raw.length === 0) {
        throw new Error(`Missing upload path for field "${step.fieldKey}"`);
      }
      const info = await stat(raw).catch(() => null);
      if (!info?.isFile()) {
        throw new Error(`Upload path for field "${step.fieldKey}" is not a file`);
      }
      await locator.setInputFiles(raw, { timeout: ctx.timeout });
      await log("info", `Uploaded file for field "${step.fieldKey}"`);
      break;
    }

    case "press": {
      if (step.selectors) {
        const { locator } = await resolve(step.selectors);
        await locator.press(step.key, { timeout: ctx.timeout });
      } else {
        await page.keyboard.press(step.key);
      }
      await log("info", `Pressed key ${step.key}`);
      break;
    }

    case "wait": {
      if (step.kind === "ms") {
        const ms = Number(step.value);
        if (!Number.isFinite(ms) || ms < 0) throw new Error("Wait value must be a non-negative number of milliseconds");
        await page.waitForTimeout(ms);
      } else if (step.kind === "selector") {
        await page.locator(String(step.value)).first().waitFor({ state: "visible", timeout: ctx.timeout });
      } else if (step.kind === "url") {
        await page.waitForURL(String(step.value), { timeout: ctx.timeout });
      } else {
        await page.waitForLoadState("networkidle", { timeout: ctx.timeout });
      }
      await log("info", `Waited (${step.kind})`);
      break;
    }

    case "extract": {
      await settleBeforeExtract(page, ctx.timeout);
      const { locator } = await resolve(step.selectors);
      const read = async (): Promise<string | null> => {
        if (step.attribute === "text") return readText(locator);
        if (step.attribute === "value") return locator.inputValue({ timeout: ctx.timeout });
        return locator.getAttribute(step.attribute, { timeout: ctx.timeout });
      };
      const value = await extractWhenReady(read, ctx.timeout);
      ctx.outputs[step.outputKey] = value;
      ctx.meta[step.outputKey] = metaForValue(value, "html");
      await log("info", `Extracted "${step.outputKey}"`);
      break;
    }

    case "extractStructured": {
      await settleBeforeExtract(page, ctx.timeout);
      const { locator } = await resolve(step.selectors);
      const value = await extractWhenReady(
        () => extractStructured(locator, step.root),
        ctx.timeout,
      );
      ctx.outputs[step.root.key] = value;
      ctx.meta[step.root.key] = metaForValue(value, "html");
      await log("info", `Extracted structured data into "${step.root.key}"`);
      break;
    }

    case "extractApi": {
      ctx.outputs[step.outputKey] = await runApiExtract(step, ctx);
      await log("info", `Extracted API data into "${step.outputKey}"`);
      break;
    }

    case "screenshot": {
      await mkdir(ctx.runDir, { recursive: true });
      const path = join(ctx.runDir, step.name);
      await page.screenshot({ path, fullPage: step.fullPage, timeout: ctx.timeout });
      ctx.artifacts.push({ kind: "SCREENSHOT", path, name: step.name });
      await log("info", `Screenshot saved as ${step.name}`);
      break;
    }

    case "assert": {
      if (step.kind === "visible") {
        await resolve(step.selectors ?? []);
      } else if (step.kind === "text") {
        const { locator } = await resolve(step.selectors ?? []);
        const text = await readText(locator);
        if (!text.includes(step.value ?? "")) {
          throw new Error(`Assertion failed: text does not include "${step.value ?? ""}"`);
        }
      } else {
        if (!page.url().includes(step.value ?? "")) {
          throw new Error(`Assertion failed: URL "${page.url()}" does not include "${step.value ?? ""}"`);
        }
      }
      await log("info", `Assertion passed (${step.kind})`);
      break;
    }

    case "intent": {
      if (!agentConfig().intentEnabled) {
        throw new Error("Intent execution is disabled. Set AGENT_ENABLED=true and AGENT_INTENT_ENABLED=true.");
      }
      const result = await runIntent(page, step.intent, { timeoutMs: ctx.timeout });
      const metaKey = step.outputKey ?? "intent";
      if (step.outputKey) {
        const value = result.outputs[step.outputKey] ?? Object.values(result.outputs)[0] ?? null;
        ctx.outputs[step.outputKey] = value;
      } else {
        Object.assign(ctx.outputs, result.outputs);
      }
      ctx.meta[metaKey] = {
        ...metaForValue(result.outputs, "html"),
        rowsFound: typeof result.meta.rowsFound === "number" ? result.meta.rowsFound : undefined,
        rowsAfterFilter: typeof result.meta.rowsAfterFilter === "number" ? result.meta.rowsAfterFilter : undefined,
        pagesVisited: typeof result.meta.pagesVisited === "number" ? result.meta.pagesVisited : undefined,
        layerByStep:
          result.meta.layerByStep && typeof result.meta.layerByStep === "object"
            ? (result.meta.layerByStep as Record<string, string>)
            : undefined,
      };
      if (result.status !== "SUCCESS") throw new Error(result.error ?? "Intent step failed");
      await log("info", `Intent "${step.intent.type}" completed`);
      break;
    }

    case "goal": {
      const config = agentConfig();
      if (!config.goalEnabled) {
        throw new Error("Goal execution is disabled. Set AGENT_ENABLED=true and AGENT_GOAL_ENABLED=true.");
      }
      const result = await runGoal({
        page,
        goal: step.goal,
        client: createAgentClient(config),
        config,
        log: (entry) => ctx.log(entry.level, entry.message, entry.stepId ?? step.id),
        priority: "api",
      });
      if (result.outputs) Object.assign(ctx.outputs, result.outputs);
      const metaKey = step.outputKey ?? "goal";
      ctx.meta[metaKey] = {
        ...metaForValue(result.outputs ?? {}, "html"),
        layerByStep: Object.fromEntries(result.steps.map((record) => [String(record.step), record.layer])),
      };
      if (result.status !== "SUCCESS") throw new Error(result.error ?? "Goal step failed");
      await log("info", `Goal completed in ${result.steps.length} step(s)`);
      break;
    }
  }

  return {};
}
