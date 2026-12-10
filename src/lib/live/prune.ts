import { buildPruneScript } from "@agent/page-pruner";
import type { PruneResult } from "@agent/types";

type PruneWindow = Window & { __thinklesslyAgentPrune?: () => PruneResult };

/**
 * Runs the page-pruner inside the same-origin proxied iframe and returns the
 * numbered elements + table metadata. Never returns raw HTML.
 */
export function pruneLiveFrame(doc: Document | null): PruneResult | null {
  if (!doc) return null;
  const win = doc.defaultView as PruneWindow | null;
  if (!win) return null;

  if (typeof win.__thinklesslyAgentPrune !== "function") {
    try {
      const script = doc.createElement("script");
      script.setAttribute("data-thinklessly-pruner", "");
      script.textContent = buildPruneScript();
      (doc.head ?? doc.documentElement).appendChild(script);
      script.remove();
    } catch {
      return null;
    }
  }

  try {
    return win.__thinklesslyAgentPrune?.() ?? null;
  } catch {
    return null;
  }
}