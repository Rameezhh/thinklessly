import { isFetchIntent, type FetchIntent } from "@shared/intent-spec";
import { parseDefinition, type AutomationDefinition, type Field, type Step } from "@shared/definition";

export type EditResult =
  | { ok: true; definition: AutomationDefinition; message: string }
  | { ok: false; message: string };

const EMPTY_HELP =
  "Tell the AI what to change, for example: \"use all pages\", \"limit 25\", \"only the latest\", \"remove step 3\", or \"make step 2 optional\".";

/** The data-collecting step the pagination edit should target (usually the last one). */
function lastExtractionIndex(steps: Step[]): number {
  for (let index = steps.length - 1; index >= 0; index -= 1) {
    const type = steps[index].type;
    if (type === "extractStructured" || type === "extractApi" || type === "intent") return index;
  }
  return -1;
}

/** Instructions that describe a page action the AI should perform on its own. */
const ACTION_TEXT =
  /\b(click|select|choose|pick|fill|type|enter|submit|press|tap|open|navigate|go to|check|tick|continue|login|sign in|payment|till|switch|toggle|upload|download|accept|confirm)\b/i;



/** Pulls a literal search term out of "find Stella Briggs", if one is present. */
function extractFindTerm(text: string): string | undefined {
  const match =
    /\b(?:find|filter(?:\s+by)?|only\s+show|only\s+get|search(?:\s+for)?|orders?\s+(?:of|for)|customers?\s+(?:named|with|of))\s+"?([A-Za-z][A-Za-z0-9 .'&-]{1,60}?)"?(?=$|[.,;]|\s+(?:and|from|across|in|on|only|where|which|then|but|orders?)\b)/i.exec(
      text,
    );
  if (!match?.[1]) return undefined;
  const term = match[1]
    .trim()
    .replace(/^["']|["']$/g, "")
    .replace(/^(?:the|a|an)\s+/i, "")
    .trim();
  if (!term) return undefined;
  // Drop vague phrases like "that customer's orders"; keep real names/values.
  if (term === term.toLowerCase() && /\b(customer|order|orders|data|table|page|pages|result|results|that|this|these|those|all|every)\b/i.test(term)) {
    return undefined;
  }
  return term.slice(0, 80);
}

/** Adds or updates the run-time "Find" input. */
function ensureFindField(fields: Field[], term: string | undefined): Field[] {
  const existing = fields.find((field) => field.key === "find");
  if (existing) {
    return fields.map((field) =>
      field.key === "find" && term ? { ...field, defaultValue: term } : field,
    );
  }
  const field: Field = {
    key: "find",
    label: "Find",
    type: "text",
    secret: false,
    required: false,
    ...(term ? { defaultValue: term } : {}),
    description: "Leave blank to return everything.",
  };
  return [...fields, field];
}

/** Reads "scroll to the end 2 to 3 times" -> e.g. 3. Returns null if not a scroll. */
function parseScrollCount(lower: string): number | null {
  if (!/\bscroll\b/.test(lower)) return null;
  const range = /(\d{1,2})\s*(?:-|to|–)\s*(\d{1,2})/.exec(lower);
  if (range) return Math.min(10, Math.max(1, Number(range[2])));
  const times = /(\d{1,2})\s*(?:times|time)/.exec(lower);
  if (times) return Math.min(10, Math.max(1, Number(times[1])));
  return 3;
}

/** Reads "minimum 120 rows" / "at least 120 records" -> 120. Returns null if absent. */
function parseMinRows(lower: string): number | null {
  const match =
    /\b(?:minimum|min|at\s+least|more\s+than|over|until|till|reach|up\s+to|need|want)\b[^0-9]{0,20}(\d{1,6})\s*(?:rows?|records?|items?|orders?|results?|entries)\b/.exec(
      lower,
    ) ?? /\b(\d{1,6})\s*(?:rows?|records?|items?|orders?|results?|entries)\b/.exec(lower);
  if (!match) return null;
  const value = Number(match[1]);
  return Number.isFinite(value) && value >= 1 ? Math.min(100000, value) : null;
}

/** Picks a page-like query parameter from the request URL, defaulting to "page". */
function pageParamFor(requestUrl: string): string {
  try {
    const url = new URL(requestUrl);
    for (const key of url.searchParams.keys()) {
      if (/^(page|pageNumber|pageNo|pageIndex|p|offset|start)$/i.test(key)) return key;
    }
  } catch {
    // Not a full URL; use the default.
  }
  return "page";
}

/**
 * Applies a natural-language edit to an automation definition using deterministic
 * rules (no model required). Recognized commands are applied; anything else is
 * saved as guidance on the definition so the user's words are never lost.
 */
export function editDefinition(definition: AutomationDefinition, instruction: string): EditResult {
  const text = instruction.trim();
  if (!text) return { ok: false, message: EMPTY_HELP };
  const lower = text.toLowerCase();
  let steps: Step[] = [...definition.steps];
  let fields: Field[] = [...definition.fields];
  const applied: string[] = [];

  const updateFetch = (apply: (intent: FetchIntent) => FetchIntent, describe: string): void => {
    let touched = false;
    steps = steps.map((step) => {
      if (step.type === "intent" && isFetchIntent(step.intent)) {
        touched = true;
        return { ...step, intent: apply(step.intent) };
      }
      return step;
    });
    if (touched) applied.push(describe);
  };

  if (/\b(all|every|entire|whole)\b[^.]*\bpages?\b|\bpagination\b|\ball results\b|\bnext page\b/.test(lower)) {
    const index = lastExtractionIndex(steps);
    const target = index >= 0 ? steps[index] : undefined;
    if (target?.type === "extractStructured" && target.root.kind === "list") {
      steps[index] = { ...target, pagination: { maxPages: 50 } };
      applied.push("collect every page of the list");
    } else if (target?.type === "extractApi") {
      steps[index] = {
        ...target,
        pagination: { param: pageParamFor(target.request.url), start: 1, maxPages: 50 },
      };
      applied.push("collect every page from the API");
    } else if (target?.type === "intent" && isFetchIntent(target.intent)) {
      steps[index] = {
        ...target,
        intent: { ...target.intent, pagination: { mode: "until_exhausted", max_pages: 50 } },
      };
      applied.push("read every page until the end");
    } else {
      updateFetch(
        (intent) => ({ ...intent, pagination: { mode: "until_exhausted", max_pages: 50 } }),
        "read every page until the end",
      );
    }
  }

  const limitMatch =
    /\b(?:limit|max|top|first|latest|newest)\s+(?:to\s+)?(\d{1,4})\b/.exec(lower) ??
    /\b(\d{1,4})\s+(?:rows|items|results|records)\b/.exec(lower);
  if (limitMatch) {
    const limit = Math.max(1, Math.min(2000, Number(limitMatch[1])));
    updateFetch((intent) => ({ ...intent, limit }), `limit the results to ${limit}`);
  }

  if (/\b(only|just)\b[^.]*\b(latest|newest|recent)\b/.test(lower)) {
    const one = /\b(one|1)\b/.test(lower);
    updateFetch(
      (intent) => ({ ...intent, type: "fetch_latest", limit: one ? 1 : intent.limit }) as FetchIntent,
      "keep only the newest items",
    );
  }

  const removeMatch = /\b(remove|delete|drop|disable)\s+step\s+(\d{1,3})\b/.exec(lower);
  if (removeMatch) {
    const index = Number(removeMatch[2]) - 1;
    if (index < 0 || index >= steps.length) {
      return { ok: false, message: `There is no step ${removeMatch[2]}.` };
    }
    if (removeMatch[1] === "disable") {
      steps = steps.map((step, current) => (current === index ? { ...step, enabled: false } : step));
      applied.push(`disable step ${index + 1}`);
    } else {
      steps = steps.filter((_, current) => current !== index);
      applied.push(`remove step ${index + 1}`);
    }
  }

  const critMatch = /\b(?:make\s+)?step\s+(\d{1,3})\s+(required|optional|preferred)\b/.exec(lower);
  if (critMatch) {
    const index = Number(critMatch[1]) - 1;
    const criticality = critMatch[2] as "required" | "optional" | "preferred";
    if (index < 0 || index >= steps.length) {
      return { ok: false, message: `There is no step ${critMatch[1]}.` };
    }
    steps = steps.map((step, current) => (current === index ? { ...step, criticality } : step));
    applied.push(`make step ${index + 1} ${criticality}`);
  }

  // "find X / filter by X / only show X" -> add a Find input and filter the data step.
  const wantsFind =
    /\b(find|filter(?:\s+by)?|only\s+(?:show|get)|search\s+for|orders?\s+(?:of|for)|customers?\s+(?:named|with|of))\b/i.test(
      lower,
    );
  if (wantsFind) {
    const term = extractFindTerm(text);
    fields = ensureFindField(fields, term);
    const index = lastExtractionIndex(steps);
    const target = index >= 0 ? steps[index] : undefined;
    if (target && (target.type === "extractStructured" || target.type === "extractApi")) {
      steps[index] = {
        ...target,
        filter: { field: "any", valueFrom: "field" as const, fieldKey: "find", op: "contains" as const, caseSensitive: false },
      };
      applied.push(term ? `filter results to "${term}"` : "filter results using the Find input");
    } else {
      applied.push(term ? `added a Find input defaulted to "${term}"` : "added a Find input");
    }
  }

// "scroll to the end N times" -> add real scroll steps before the extraction,
// so the list loads more rows before we read it.
  const scrollCount = parseScrollCount(lower);
  if (scrollCount) {
    const minRows = parseMinRows(lower);
    const index = lastExtractionIndex(steps);
    const target = index >= 0 ? steps[index] : undefined;
    // Replace any scroll steps a previous edit added, so re-applying the same
    // instruction does not pile up duplicate scrolls.
    steps = steps.filter((step) => !step.id.startsWith("scroll-"));

    if (minRows && target?.type === "extractStructured" && target.root.kind === "list") {
      // "scroll until at least N rows then extract" -> a real runtime loop.
      const at = steps.findIndex((step) => step.id === target.id);
      steps[at] = {
        ...target,
        pagination: { mode: "scroll", minRows, maxPages: 50, maxIterations: 60, stopWhenNoGrowth: 2 },
      };
      applied.push(`scroll until at least ${minRows} rows, then extract`);
    } else {
      const key = /\btop\b/i.test(lower) ? "Home" : /\b(end|bottom)\b/i.test(lower) ? "End" : "PageDown";
      const insertAt = lastExtractionIndex(steps);
      const stamp = Date.now().toString(36);
      const block: Step[] = [];
      for (let step = 0; step < scrollCount; step += 1) {
        block.push({
          id: `scroll-${stamp}-${step + 1}`,
          type: "press",
          key,
          enabled: true,
          optional: false,
          criticality: "preferred",
          label: `Scroll ${key === "End" ? "to the end" : key} (${step + 1}/${scrollCount})`,
        });
        block.push({
          id: `scroll-wait-${stamp}-${step + 1}`,
          type: "wait",
          kind: "ms",
          value: 900,
          enabled: true,
          optional: false,
          criticality: "optional",
          label: "Wait for content to load",
        });
      }
      if (insertAt >= 0) steps.splice(insertAt, 0, ...block);
      else steps.push(...block);
      applied.push(`scroll ${key === "End" ? "to the end" : key} ${scrollCount} time(s)`);
    }
  }

  // Free-form instructions are stored as the objective (the runtime AI pilot
  // follows them when a dialog/issue appears). We do NOT add slow goal steps,
  // which used the model on every run and caused timeouts/retries.
  if (applied.length === 0 && ACTION_TEXT.test(lower)) {
    applied.push("saved the instruction as the automation objective");
  }

  // Keep the user's latest instruction as the objective the runtime AI follows.
  const notes = definition.intent?.trim() ?? "";
  const nextIntent = (
    notes.includes(text) ? notes : [notes, text].filter(Boolean).join("\n")
  ).slice(0, 3900);

  let next: AutomationDefinition;
  try {
    next = parseDefinition({
      ...definition,
      fields,
      steps,
      intent: nextIntent || undefined,
      aiReview: { pending: true },
    });
  } catch (error) {
    return {
      ok: false,
      message: error instanceof Error ? error.message : "That change produced an invalid automation.",
    };
  }

  return {
    ok: true,
    definition: next,
    message:
      applied.length > 0
        ? `Applied: ${applied.join(", ")}.`
        : `Saved your instruction as guidance: "${text}".`,
  };
}