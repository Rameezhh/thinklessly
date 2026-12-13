import { mkdir, stat } from "node:fs/promises";
import { join } from "node:path";
import type { Locator, Page } from "playwright";
import type { CheckValue, ExtractField, ExtractionFilter, FillValue, Selector, SelectValue, Step } from "@shared/definition";
import { filterRows } from "@shared/filter";
import { agentConfig } from "@shared/agent-config";
import { metaForValue } from "@shared/normalize";
import { createAgentClient, decide, executeDecision, prunePage, runGoal } from "../../agent/index";
import { healWithAgent } from "../../agent/healer";
import { runIntent } from "../../agent/intent-runner";
import { resolveLocator, type ResolvedLocator } from "./selectors";
import { settleAfterAction, settleAfterNavigation, settleBeforeExtract } from "./settle";
import { extractStructured } from "./structured";
import { runApiExtract } from "./api";
import { blockedFromStatus, detectBlocked, type BlockedInfo } from "./blocked";
import type { StepContext } from "./types";

export type StepOutcome = { blocked?: BlockedInfo };

const hasOwn = (value: object, key: string) => Object.prototype.hasOwnProperty.call(value, key);

const SCROLL_KEYS: Record<string, "top" | "bottom"> = {
  End: "bottom",
  PageDown: "bottom",
  Home: "top",
  PageUp: "top",
};

/**
 * Scrolls the window and any scrollable container to the top/bottom. Pressing
 * End/Home/PageDown also moves the page, but lazy/infinite lists often live in
 * their own scroll container (a fixed-height table), so we scroll those too
 * before the next extraction.
 */
async function scrollToExtreme(page: Page, edge: "top" | "bottom"): Promise<void> {
  await page
    .evaluate((to) => {
      const scrollElement = (element: Element): void => {
        const node = element as HTMLElement;
        const style = getComputedStyle(element);
        const scrollable = node.scrollHeight > node.clientHeight + 4 && /(auto|scroll|overlay)/.test(style.overflowY);
        if (scrollable) node.scrollTop = to === "top" ? 0 : node.scrollHeight;
      };
      if (document.scrollingElement) scrollElement(document.scrollingElement);
      for (const element of Array.from(document.querySelectorAll("div, main, section, table, tbody"))) {
        scrollElement(element);
      }
      window.scrollTo(0, to === "top" ? 0 : document.body.scrollHeight);
    }, edge)
    .catch(() => undefined);
}

/** Resolves the filter term from a literal or a run-time field (the "Find" input). */
function filterTerm(filter: ExtractionFilter | undefined, ctx: StepContext): string {
  if (!filter) return "";
  if (filter.valueFrom === "literal") return (filter.literal ?? "").trim();
  const key = filter.fieldKey;
  if (!key) return "";
  if (hasOwn(ctx.secrets, key)) return String(ctx.secrets[key] ?? "").trim();
  if (hasOwn(ctx.inputs, key)) {
    const raw = ctx.inputs[key];
    return raw === undefined || raw === null ? "" : String(raw).trim();
  }
  const field = ctx.definition.fields.find((item) => item.key === key);
  return field?.defaultValue !== undefined ? String(field.defaultValue).trim() : "";
}

function applyExtractionFilter(
  value: unknown,
  filter: ExtractionFilter | undefined,
  ctx: StepContext,
): unknown {
  if (!filter || !Array.isArray(value)) return value;
  const term = filterTerm(filter, ctx);
  if (!term) return value;
  return filterRows(value, term, {
    field: filter.field,
    op: filter.op,
    caseSensitive: filter.caseSensitive,
  });
}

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

const NEXT_TEXT = /^(next|next page|next ›|›|»|→|>|older|more|load more|show more|view more|more results)$/i;

async function isEnabled(element: Locator): Promise<boolean> {
  if (await element.isDisabled().catch(() => false)) return false;
  return (await element.getAttribute("aria-disabled").catch(() => null)) !== "true";
}

/** Column headers recorded in the extract tree, used to find the right table. */
function collectRootHeaders(root: ExtractField): string[] {
  const headers: string[] = [];
  const walk = (field: ExtractField): void => {
    if (field.kind === "value") {
      if (field.header) headers.push(field.header.replace(/\s+/g, " ").trim().toLowerCase());
      return;
    }
    for (const child of field.fields) walk(child);
  };
  walk(root);
  return headers;
}

/** Picks the visible table whose headers best match the recorded columns. */
async function pickBestTable(page: Page, root: ExtractField): Promise<Locator | null> {
  const wanted = collectRootHeaders(root);
  if (wanted.length === 0) return null;
  const tables = page.locator("table");
  const count = Math.min(await tables.count().catch(() => 0), 15);
  let best: { locator: Locator; score: number; rows: number } | null = null;
  for (let index = 0; index < count; index += 1) {
    const table = tables.nth(index);
    if (!(await table.isVisible().catch(() => false))) continue;
    const headers = await table
      .evaluate((element) => {
        const node = element as HTMLTableElement;
        const row = node.tHead?.rows[0] ?? node.rows[0] ?? null;
        if (!row) return [] as string[];
        return Array.from(row.cells).map((cell) => (cell.textContent ?? "").replace(/\s+/g, " ").trim().toLowerCase());
      })
      .catch(() => [] as string[]);
    if (headers.length === 0) continue;
    let score = 0;
    for (const wantedHeader of wanted) {
      if (headers.some((header) => header === wantedHeader || header.includes(wantedHeader) || wantedHeader.includes(header))) {
        score += 1;
      }
    }
    if (score === 0) continue;
    const rows = await table.locator("tbody tr").count().catch(() => 0);
    if (!best || score > best.score || (score === best.score && rows > best.rows)) {
      best = { locator: table, score, rows };
    }
  }
  return best?.locator ?? null;
}

/** Waits for a matching table to appear (the page may still be loading). */
async function waitForBestTable(page: Page, root: ExtractField, timeoutMs: number): Promise<Locator | null> {
  if (collectRootHeaders(root).length === 0) return null;
  const deadline = Date.now() + Math.min(timeoutMs, 12000);
  for (;;) {
    const table = await pickBestTable(page, root).catch(() => null);
    if (table) return table;
    if (Date.now() >= deadline) return null;
    await page.waitForTimeout(400);
  }
}

type PageCandidate = { locator: Locator; pageNumber?: number; label: string };

/** Builds an ordered list of plausible "next page" controls to try. */
async function collectPagerCandidates(
  page: Page,
  nextSelectors: Selector[] | undefined,
  lastPage: number,
): Promise<PageCandidate[]> {
  const out: PageCandidate[] = [];
  const seen = new Set<string>();

  const push = async (locator: Locator, pageNumber: number | undefined, label: string): Promise<void> => {
    if (!(await locator.isVisible().catch(() => false))) return;
    if (!(await isEnabled(locator))) return;
    const key = `${pageNumber ?? ""}|${label}`;
    if (seen.has(key)) return;
    seen.add(key);
    out.push({ locator, pageNumber, label });
  };

  // Ant Design tables (this app uses ant-* classes): the Next item is
  // deterministic, so try it before the generic heuristics.
  const antNext = page.locator(
    "li.ant-pagination-next button, li.ant-pagination-next, .ant-pagination-next button, [aria-label='Next Page'], [title='Next Page']",
  );
  const antCount = Math.min(await antNext.count().catch(() => 0), 3);
  for (let index = 0; index < antCount; index += 1) {
    await push(antNext.nth(index), undefined, "ant next");
  }

  if (nextSelectors && nextSelectors.length > 0) {
    const resolved = await resolveLocator(page, nextSelectors, 3000, () => undefined).catch(() => null);
    if (resolved) await push(resolved.locator, undefined, "recorded next");
  }

  // Prefer controls inside a pagination container.
  const scopes = page.locator("[class*='pagin' i], nav[aria-label*='pagin' i], [aria-label*='pagin' i]");
  const scopeCount = Math.min(await scopes.count().catch(() => 0), 5);
  for (let scopeIndex = 0; scopeIndex < scopeCount; scopeIndex += 1) {
    const scoped = scopes.nth(scopeIndex).locator("a, button, [role='button'], [role='link'], span, li");
    const count = Math.min(await scoped.count().catch(() => 0), 60);
    for (let index = 0; index < count; index += 1) {
      const element = scoped.nth(index);
      const text = (await element.innerText().catch(() => "")).replace(/\s+/g, " ").trim();
      const aria = (await element.getAttribute("aria-label").catch(() => null)) ?? "";
      const number = /^\d{1,3}$/.test(text) ? Number(text) : undefined;
      const isNext =
        NEXT_TEXT.test(text) || NEXT_TEXT.test(aria) || /\bnext\b/i.test(aria) || text === "•••" || text === "...";
      if (!isNext && number === undefined) continue;
      if (number !== undefined && (number === 1 || (lastPage >= 0 && number <= lastPage))) continue;
      await push(element, number, text || aria || "page control");
    }
  }

  // Whole-page fallback for "Next" labels / page numbers.
  if (out.length === 0) {
    const candidates = page.locator("a, button, [role='button'], [role='link'], [aria-label]");
    const count = Math.min(await candidates.count().catch(() => 0), 300);
    for (let index = 0; index < count; index += 1) {
      const element = candidates.nth(index);
      const text = (await element.innerText().catch(() => "")).replace(/\s+/g, " ").trim();
      const aria = (await element.getAttribute("aria-label").catch(() => null)) ?? "";
      const number = /^\d{1,3}$/.test(text) ? Number(text) : undefined;
      const isNext = NEXT_TEXT.test(text) || NEXT_TEXT.test(aria) || /\bnext\b/i.test(aria);
      if (!isNext && number === undefined) continue;
      if (number !== undefined && (number === 1 || (lastPage >= 0 && number <= lastPage))) continue;
      await push(element, number, text || aria || "page control");
      if (out.length >= 12) break;
    }
  }

  out.sort((left, right) => {
    if (left.pageNumber !== undefined && right.pageNumber !== undefined) return left.pageNumber - right.pageNumber;
    if (left.pageNumber !== undefined) return -1;
    if (right.pageNumber !== undefined) return 1;
    return 0;
  });
  return out.slice(0, 12);
}

/**
 * AI pagination fallback: when the recorded/heuristic pager is not found, the
 * local model looks at the page and clicks the control that opens the next page.
 */
async function aiClickNextPage(
  page: Page,
  timeoutMs: number,
  logFn: (entry: { level: "info" | "warn" | "error"; message: string; stepId?: string }) => void | Promise<void>,
): Promise<boolean> {
  const config = agentConfig();
  if (!config.enabled) return false;
  const client = createAgentClient(config);
  const health = await client.health().catch(() => ({ ok: false, latencyMs: 0 }));
  if (!health.ok) return false;

  const prune = await prunePage(page);
  if (prune.elements.length === 0) return false;

  const decision = await decide(client, {
    goal: "Click the pagination control to open the NEXT page of the results table (labels like Next, ›, », →, or the next page number such as 2, 3). Do not change filters or sorting and do not open a row. If there is no next page, reply done.",
    prune,
    history: [],
    priority: "api",
    timeoutMs: Math.min(config.callTimeoutMs, timeoutMs),
  }).catch(() => null);

  if (!decision || decision.action !== "click") return false;
  const executed = await executeDecision(page, decision, prune, Math.min(config.callTimeoutMs, timeoutMs));
  if (!executed.ok) return false;
  await logFn({ level: "info", message: `AI clicked the next page (${decision.reason})` });
  return true;
}

/** Extracts a list across pages, clicking Next until no new rows appear. */
async function extractStructuredPaginated(
  page: Page,
  selectors: Selector[],
  root: ExtractField,
  pagination: { next?: Selector[]; maxPages: number },
  timeoutMs: number,
  logFn: (entry: { level: "info" | "warn" | "error"; message: string; stepId?: string }) => void | Promise<void>,
  resolveFn: (selectors: Selector[]) => Promise<ResolvedLocator>,
): Promise<unknown[]> {
  const collected: unknown[] = [];
  const seen = new Set<string>();
  let pages = 0;
  let lastPage = -1;

  // Reads the current page, waiting for real rows (ignores a "No data" state).
  const readRows = async (): Promise<unknown[]> => {
    const bestTable = await waitForBestTable(page, root, timeoutMs);
    const locator = bestTable ?? (await resolveFn(selectors)).locator;
    const value = await extractWhenReady(
      () => extractStructured(locator, root, { maxItems: 2000 }),
      timeoutMs,
    );
    return Array.isArray(value) ? value.filter((row) => !looksEmptyExtract(row)) : [];
  };

  // Polls until the table shows different rows (i.e. the next page loaded).
  const waitForChangedRows = async (previousSignature: string, budgetMs: number): Promise<unknown[]> => {
    const deadline = Date.now() + budgetMs;
    for (;;) {
      let next: unknown[] = [];
      try {
        next = await readRows();
      } catch {
        next = [];
      }
      if (next.length > 0 && JSON.stringify(next) !== previousSignature) return next;
      if (Date.now() >= deadline) return [];
      await new Promise((resolve) => setTimeout(resolve, 300));
    }
  };

  // Wait for the first page's data to finish loading.
  let rows: unknown[] = [];
  const initialDeadline = Date.now() + Math.min(timeoutMs, 20000);
  for (;;) {
    try {
      rows = await readRows();
    } catch {
      rows = [];
    }
    if (rows.length > 0) break;
    if (Date.now() >= initialDeadline) break;
    await new Promise((resolve) => setTimeout(resolve, 400));
  }

  while (rows.length > 0 && pages < pagination.maxPages) {
    const signature = JSON.stringify(rows);
    for (const row of rows) {
      const rowSignature = JSON.stringify(row);
      if (!seen.has(rowSignature)) {
        seen.add(rowSignature);
        collected.push(row);
      }
    }
    pages += 1;
    if (pages >= pagination.maxPages) break;

    let advanced: unknown[] = [];

    // Try every plausible pager control until the table actually changes.
    const candidates = await collectPagerCandidates(page, pagination.next, lastPage).catch(() => []);
    for (const candidate of candidates) {
      const clicked = await candidate.locator
        .click({ timeout: Math.min(timeoutMs, 4000) })
        .then(() => true)
        .catch(() => false);
      if (!clicked) continue;
      await settleAfterAction(page, timeoutMs);
      advanced = await waitForChangedRows(signature, Math.min(timeoutMs, 5000));
      if (advanced.length > 0) {
        if (candidate.pageNumber !== undefined) lastPage = candidate.pageNumber;
        await logFn({ level: "info", message: `Advanced to next page via "${candidate.label}"` });
        break;
      }
    }

    // AI fallback: let the model look at the page and click the next page.
    if (advanced.length === 0) {
      const clickedByAi = await aiClickNextPage(page, timeoutMs, logFn).catch(() => false);
      if (clickedByAi) {
        await settleAfterAction(page, timeoutMs);
        advanced = await waitForChangedRows(signature, Math.min(timeoutMs, 15000));
      }
    }

    if (advanced.length === 0) break;
    rows = advanced;
  }

  await logFn({
    level: "info",
    message: `Paginated extraction collected ${collected.length} row(s) from ${pages} page(s)`,
  });
  return collected;
}

/**
 * Extracts a list while scrolling (infinite scroll / lazy loading). When
 * scrolling stops adding rows it also tries a Next / "Load more" control, so
 * the same loop works for both infinite lists and server-paginated tables.
 */
async function extractStructuredScrolling(
  page: Page,
  selectors: Selector[],
  root: ExtractField,
  options: { minRows?: number; maxIterations: number; stopWhenNoGrowth: number; next?: Selector[] },
  timeoutMs: number,
  logFn: (entry: { level: "info" | "warn" | "error"; message: string; stepId?: string }) => void | Promise<void>,
  resolveFn: (selectors: Selector[]) => Promise<ResolvedLocator>,
): Promise<unknown[]> {
  const collected: unknown[] = [];
  const seen = new Set<string>();
  const target = options.minRows;
  let stagnant = 0;

  const addRows = (rows: unknown[]): void => {
    for (const row of rows) {
      const signature = JSON.stringify(row);
      if (!seen.has(signature)) {
        seen.add(signature);
        collected.push(row);
      }
    }
  };

  const readRows = async (): Promise<unknown[]> => {
    const bestTable = await waitForBestTable(page, root, timeoutMs);
    const locator = bestTable ?? (await resolveFn(selectors)).locator;
    const value = await extractWhenReady(
      () => extractStructured(locator, root, { maxItems: 5000 }),
      timeoutMs,
    );
    return Array.isArray(value) ? value.filter((row) => !looksEmptyExtract(row)) : [];
  };

  for (let iteration = 0; iteration < options.maxIterations; iteration += 1) {
    addRows(await readRows());
    if (target !== undefined && collected.length >= target) break;

    const before = collected.length;
    await scrollToExtreme(page, "bottom");
    await page.waitForTimeout(800);
    addRows(await readRows().catch(() => []));

    if (collected.length > before) {
      stagnant = 0;
      continue;
    }

    // Scrolling added nothing: try a Next / "Load more" control once.
    const candidates = await collectPagerCandidates(page, options.next, -1).catch(() => []);
    let advanced = false;
    for (const candidate of candidates) {
      const clicked = await candidate.locator
        .click({ timeout: Math.min(timeoutMs, 4000) })
        .then(() => true)
        .catch(() => false);
      if (!clicked) continue;
      await settleAfterAction(page, timeoutMs);
      const after = collected.length;
      addRows(await readRows().catch(() => []));
      if (collected.length > after) {
        advanced = true;
        await logFn({ level: "info", message: `Advanced via "${candidate.label}"` });
        break;
      }
    }

    // Last resort: let the AI look at the page and click the next page. This is
    // the AI running in the middle of the automation to keep loading rows.
    if (!advanced && (await aiClickNextPage(page, timeoutMs, logFn).catch(() => false))) {
      await settleAfterAction(page, timeoutMs);
      const afterAi = collected.length;
      addRows(await readRows().catch(() => []));
      if (collected.length > afterAi) {
        advanced = true;
        await logFn({ level: "info", message: "AI advanced to the next page while loading rows" });
      }
    }

    if (advanced) {
      stagnant = 0;
      continue;
    }
    stagnant += 1;
    if (stagnant >= options.stopWhenNoGrowth) break;
  }

  await logFn({
    level: "info",
    message: `Scroll extraction collected ${collected.length} row(s)${target ? ` (target ${target})` : ""}`,
  });
  return collected;
}

export async function executeStep(step: Step, ctx: StepContext): Promise<StepOutcome> {
  const page = ctx.page;
  const log = (level: "info" | "warn" | "error", message: string) => ctx.log(level, message, step.id);
  const logFn = (entry: { level: "info" | "warn" | "error"; message: string; stepId?: string }) =>
    ctx.log(entry.level, entry.message, entry.stepId ?? step.id);

  // Saved selectors -> rules healing -> (when the local model is on) AI healing.
  // AI healing only applies to clickable/form controls, never to extract steps
  // (healing an extract to a random link produced empty data).
  const healable = ["click", "fill", "select", "check", "press", "upload"].includes(step.type);
  const resolve = async (selectors: Selector[]): Promise<ResolvedLocator> => {
    try {
      return await resolveLocator(page, selectors, ctx.timeout, logFn, step.id, step, {
        requireVisible: step.type !== "upload",
      });
    } catch (error) {
      const config = agentConfig();
      if (healable && config.enabled && config.healEnabled) {
        const healed = await healWithAgent(page, step, logFn, {
          client: createAgentClient(config),
          timeoutMs: Math.min(config.callTimeoutMs, ctx.timeout),
          stepId: step.id,
        }).catch(() => null);
        if (healed) {
          await log("warn", "AI located the element after the recorded selectors failed.");
          if (healed.selector) ctx.trace.healed = { selector: healed.selector, layer: healed.layer };
          return { locator: healed.locator, selector: { kind: "css", value: healed.selector ?? "ai-healed" } };
        }
      }
      throw error;
    }
  };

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
      await locator.scrollIntoViewIfNeeded({ timeout: 2000 }).catch(() => undefined);
      await locator.focus({ timeout: ctx.timeout }).catch(() => undefined);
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
      await locator.scrollIntoViewIfNeeded({ timeout: 2000 }).catch(() => undefined);
      await locator.focus({ timeout: ctx.timeout }).catch(() => undefined);
      const value = resolveTextValue(step.value, ctx);
      await locator.selectOption(value, { timeout: ctx.timeout });
      await log("info", "Selected option");
      break;
    }

    case "check": {
      const { locator } = await resolve(step.selectors);
      await locator.scrollIntoViewIfNeeded({ timeout: 2000 }).catch(() => undefined);
      await locator.focus({ timeout: ctx.timeout }).catch(() => undefined);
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
      } else if (SCROLL_KEYS[step.key]) {
        await scrollToExtreme(page, SCROLL_KEYS[step.key]);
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
      if (step.pagination && step.root.kind === "list") {
        const raw =
          step.pagination.mode === "scroll"
            ? await extractStructuredScrolling(
                page,
                step.selectors,
                step.root,
                {
                  minRows: step.pagination.minRows,
                  maxIterations: step.pagination.maxIterations ?? 60,
                  stopWhenNoGrowth: step.pagination.stopWhenNoGrowth ?? 2,
                  next: step.pagination.next,
                },
                ctx.timeout,
                logFn,
                resolve,
              )
            : await extractStructuredPaginated(
                page,
                step.selectors,
                step.root,
                step.pagination,
                ctx.timeout,
                logFn,
                resolve,
              );
        const value = applyExtractionFilter(raw, step.filter, ctx);
        ctx.outputs[step.root.key] = value;
        ctx.meta[step.root.key] = metaForValue(value, "html");
        if (step.filter && Array.isArray(value) && value.length !== raw.length) {
          await log("info", `Filtered "${step.root.key}" to ${value.length} of ${raw.length} row(s)`);
        }
        await log("info", `Extracted structured data into "${step.root.key}" (all pages)`);
        break;
      }
      // Prefer the visible table whose headers match the recorded columns; this
      // survives a stale CSS path or layout change.
      const bestTable = await waitForBestTable(page, step.root, ctx.timeout);
      const locator = bestTable ?? (await resolve(step.selectors)).locator;
      if (bestTable) await log("info", `Matched the data table by its headers ("${step.root.key}")`);
      const raw = await extractWhenReady(
        () => extractStructured(locator, step.root),
        ctx.timeout,
      );
      const value = applyExtractionFilter(raw, step.filter, ctx);
      ctx.outputs[step.root.key] = value;
      ctx.meta[step.root.key] = metaForValue(value, "html");
      if (step.filter && Array.isArray(value) && Array.isArray(raw) && value.length !== raw.length) {
        await log("info", `Filtered "${step.root.key}" to ${value.length} of ${raw.length} row(s)`);
      }
      await log("info", `Extracted structured data into "${step.root.key}"`);
      break;
    }

    case "extractApi": {
      const rawApi = await runApiExtract(step, ctx);
      const value = applyExtractionFilter(rawApi, step.filter, ctx);
      ctx.outputs[step.outputKey] = value;
      if (step.filter && Array.isArray(value) && Array.isArray(rawApi) && value.length !== rawApi.length) {
        await log("info", `Filtered "${step.outputKey}" to ${value.length} of ${rawApi.length} row(s)`);
      }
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
      const result = await runIntent(page, step.intent, {
        timeoutMs: ctx.timeout,
        resolveField: (key) => resolveInputValue(key, ctx),
        network: ctx.network,
        networkCursor: ctx.networkCursor,
        log: (level, text) => ctx.log(level, text, step.id),
      });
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
