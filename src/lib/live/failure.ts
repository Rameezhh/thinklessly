import {
  CHALLENGE_SELECTORS,
  continueLabelsFor,
  humanCheckboxLabels,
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
const HUMAN_CONTINUE_LABELS = [
  "continue",
  "continue to site",
  "continue to website",
  "go to site",
  "verify",
  "confirm",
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

function elementText(element: Element): string {
  return ((element as HTMLElement).innerText || element.textContent || "")
    .replace(/\s+/g, " ")
    .trim();
}

function matchesHumanLabel(value: string): boolean {
  const label = normalizeLabel(value);
  if (!label) return false;
  return humanCheckboxLabels().some((wanted) => {
    const target = normalizeLabel(wanted);
    return label === target || label.includes(target);
  });
}

function labelsFor(input: HTMLInputElement): string {
  const parts: string[] = [];
  const aria = input.getAttribute("aria-label");
  if (aria) parts.push(aria);
  const labelledBy = input.getAttribute("aria-labelledby");
  if (labelledBy) {
    for (const id of labelledBy.split(/\s+/)) {
      const target = input.ownerDocument.getElementById(id);
      if (target) parts.push(elementText(target));
    }
  }
  if (input.labels) {
    for (const label of Array.from(input.labels)) parts.push(elementText(label));
  }
  const wrapping = input.closest("label");
  if (wrapping) parts.push(elementText(wrapping));
  const container = input.closest(
    "[class*='checkbox' i], [role='checkbox'], [data-testid*='checkbox' i]",
  );
  if (container) parts.push(elementText(container));
  return parts.join(" ");
}

function clickableFor(input: HTMLInputElement): HTMLElement | null {
  const candidates: HTMLElement[] = [];
  if (input.labels) {
    for (const label of Array.from(input.labels)) candidates.push(label);
  }
  const wrapping = input.closest("label");
  if (wrapping) candidates.push(wrapping as HTMLElement);
  const container = input.closest(
    "[class*='checkbox' i], [role='checkbox'], [data-testid*='checkbox' i]",
  );
  if (container) candidates.push(container as HTMLElement);
  for (const candidate of candidates) if (isVisible(candidate)) return candidate;
  return isVisible(input) ? input : null;
}

type HumanCheck = { label: string; target: HTMLElement; checked: boolean };

function findHumanCheck(doc: Document): HumanCheck | null {
  for (const input of Array.from(doc.querySelectorAll<HTMLInputElement>("input[type='checkbox']"))) {
    const label = labelsFor(input);
    if (!matchesHumanLabel(label)) continue;
    return { label, target: clickableFor(input) ?? input, checked: input.checked };
  }

  const widgets = doc.querySelectorAll<HTMLElement>(
    "[role='checkbox'], label, [class*='checkbox' i]",
  );
  for (const widget of Array.from(widgets).slice(0, 80)) {
    if (!isVisible(widget)) continue;
    const label = elementText(widget);
    if (!matchesHumanLabel(label)) continue;
    const checked =
      widget.getAttribute("aria-checked") === "true" ||
      Boolean(widget.querySelector("input[type='checkbox']:checked"));
    return { label, target: widget, checked };
  }

  return null;
}

function findEnabledHumanContinue(doc: Document): HTMLElement | null {
  const controls = doc.querySelectorAll<HTMLElement>(
    "button, input[type='submit'], input[type='button'], [role='button']",
  );
  for (const element of Array.from(controls).slice(0, 80)) {
    if (!isVisible(element)) continue;
    if ((element as HTMLButtonElement).disabled) continue;
    if (element.getAttribute("aria-disabled") === "true") continue;
    const label = controlLabel(element);
    if (!label || isDangerousLabel(label)) continue;
    const normalized = normalizeLabel(label);
    const wanted = HUMAN_CONTINUE_LABELS.some((candidate) => {
      return normalized === candidate || normalized.startsWith(`${candidate} `);
    });
    if (wanted) return element;
  }
  return null;
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

/**
 * Clicks a safe "Continue shopping"/region/age control when the page is an
 * interstitial or looks like a soft bot check. Simple same-page "I am human"
 * checkboxes are checked first, and their Continue button is pressed once it
 * becomes enabled. This runs before the failure banner.
 */
export async function clearSafeInterstitial(doc: Document | null): Promise<string | null> {
  if (!doc) return null;

  const human = findHumanCheck(doc);
  if (human) {
    let clicked = false;
    if (!human.checked) {
      human.target.click();
      clicked = true;
      await delay(250);
    }
    for (let attempt = 0; attempt < 12; attempt += 1) {
      const control = findEnabledHumanContinue(doc);
      if (control) {
        control.click();
        clicked = true;
        break;
      }
      if (attempt < 11) await delay(200);
    }
    return clicked ? human.label : null;
  }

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
  const humanHandled = findHumanCheck(doc)?.checked === true;

  if (!humanHandled && (hasVisibleChallenge(doc) || looksLikeChallenge(haystack))) {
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