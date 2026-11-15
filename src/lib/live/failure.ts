import {
  CHALLENGE_SELECTORS,
  continueLabelsFor,
  isDangerousLabel,
  looksLikeChallenge,
  normalizeLabel,
} from "@shared/obstructions";

export type ProxyFailureKind = "challenge" | "blocked" | "timeout" | "error";

export type ProxyFailure = {
  kind: ProxyFailureKind;
  title: string;
  message: string;
};

const BLOCKED_SIGNATURES = [
  "there was an error loading",
  "access denied",
  "request blocked",
  "403 forbidden",
  "you don't have permission to access",
  "this page isn't working",
];

function isVisible(element: Element): boolean {
  try {
    const rect = element.getBoundingClientRect();
    const style = window.getComputedStyle(element);
    return (
      rect.width > 1 &&
      rect.height > 1 &&
      style.display !== "none" &&
      style.visibility !== "hidden" &&
      style.opacity !== "0"
    );
  } catch {
    return false;
  }
}

function collect(doc: Document): string {
  const parts: string[] = [];
  try {
    parts.push(doc.title || "");
  } catch {
    /* ignore */
  }
  try {
    parts.push((doc.body?.innerText ?? "").slice(0, 4000));
  } catch {
    /* ignore */
  }
  return parts.join("\n").toLowerCase();
}

function hasVisibleChallenge(doc: Document): boolean {
  for (const selector of CHALLENGE_SELECTORS) {
    try {
      const nodes = doc.querySelectorAll(selector);
      for (const node of Array.from(nodes).slice(0, 4)) {
        if (isVisible(node)) return true;
      }
    } catch {
      // Invalid selector for this document; ignore.
    }
  }
  return false;
}

const INTERSTITIAL_HINT =
  /before you (continue|proceed)|continue (shopping|to the site)|choose your (region|country|location)|select your (region|country|location)|you are about to leave|age verification|are you (18|over 18)/i;
const SAFE_CONTINUE_LABELS = [
  ...continueLabelsFor("interstitial"),
  ...continueLabelsFor("region"),
  ...continueLabelsFor("age"),
];

function controlLabel(element: Element): string {
  const input = element as HTMLInputElement;
  return (
    (element as HTMLElement).innerText ||
    input.value ||
    element.getAttribute("aria-label") ||
    element.getAttribute("title") ||
    ""
  )
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 120);
}

/**
 * Clicks a safe "Continue shopping"/region/age control when the page is an
 * interstitial or looks like a soft bot check. This runs before the failure
 * banner, so the user does not see a human-verification error for a page that
 * can simply be continued.
 */
export function clearSafeInterstitial(doc: Document | null): string | null {
  if (!doc) return null;
  const haystack = collect(doc);
  if (!INTERSTITIAL_HINT.test(haystack) && !hasVisibleChallenge(doc)) return null;

  const controls = doc.querySelectorAll(
    "button, a, [role='button'], input[type='submit'], input[type='button']",
  );
  for (const element of Array.from(controls).slice(0, 80)) {
    if (!isVisible(element)) continue;
    const label = controlLabel(element);
    if (!label || isDangerousLabel(label)) continue;
    const normalized = normalizeLabel(label);
    const wanted = SAFE_CONTINUE_LABELS.some((candidate) => {
      const target = normalizeLabel(candidate);
      return normalized === target || (target.length >= 4 && normalized.includes(target));
    });
    if (!wanted) continue;
    (element as HTMLElement).click();
    return label;
  }
  return null;
}

export function detectProxyFailure(doc: Document | null): ProxyFailure | null {
  if (!doc) return null;
  const haystack = collect(doc);

  if (hasVisibleChallenge(doc) || looksLikeChallenge(haystack)) {
    return {
      kind: "challenge",
      title: "This site is checking the browser",
      message:
        "Finish the check (for example Continue, a captcha, or “yes I’m human”) directly in the page. Recording keeps running. If the page stays blank, use Retry or Reset proxy.",
    };
  }

  if (BLOCKED_SIGNATURES.some((signature) => haystack.includes(signature))) {
    return {
      kind: "blocked",
      title: "The site blocked the proxy",
      message:
        "This page refuses proxied browsers. Switch to the real-browser recorder from the automation page, or retry with Reset proxy.",
    };
  }

  return null;
}