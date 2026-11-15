import type { Page } from "playwright";
import {
  CHALLENGE_SELECTORS,
  CHALLENGE_TEXT_PATTERNS,
  humanCheckboxLabels,
} from "@shared/obstructions";
import { patchKeepNames } from "./page-eval";

export type BlockedInfo = {
  blocked: boolean;
  reason?: string;
};

export function blockedFromStatus(status: number | null | undefined): string | null {
  if (status === 403) return "Navigation returned HTTP 403 (access denied)";
  if (status === 429) return "Navigation returned HTTP 429 (rate limited)";
  return null;
}

/**
 * True when a same-page "I am human" checkbox is already checked. The gate can
 * remain in the DOM briefly after Continue is pressed, so its text alone must
 * not keep the step blocked.
 */
async function hasCheckedHumanCheckbox(page: Page): Promise<boolean> {
  await patchKeepNames(page);
  return page
    .evaluate((labels) => {
      function normalize(value: string): string {
        return String(value || "")
          .normalize("NFKC")
          .replace(/\s+/g, " ")
          .trim()
          .toLowerCase()
          .replace(/[.!?…]+$/g, "");
      }
      function matches(value: string): boolean {
        const text = normalize(value);
        return Boolean(text) && labels.some((wanted) => {
          const target = normalize(wanted);
          return text === target || text.includes(target);
        });
      }
      function textOf(element: Element): string {
        return ((element as HTMLElement).innerText || element.textContent || "")
          .replace(/\s+/g, " ")
          .trim();
      }
      function labelsFor(input: HTMLInputElement): string {
        const parts: string[] = [];
        const aria = input.getAttribute("aria-label");
        if (aria) parts.push(aria);
        try {
          for (const label of Array.from(input.labels ?? [])) parts.push(textOf(label));
        } catch {
          // Ignore unsupported `labels`.
        }
        const wrapping = input.closest("label");
        if (wrapping) parts.push(textOf(wrapping));
        const container = input.closest(
          "[class*='checkbox' i], [role='checkbox'], [data-testid*='checkbox' i]",
        );
        if (container) parts.push(textOf(container));
        return parts.join(" ");
      }

      for (const input of Array.from(
        document.querySelectorAll<HTMLInputElement>("input[type='checkbox']:checked"),
      )) {
        if (matches(labelsFor(input))) return true;
      }
      for (const widget of Array.from(
        document.querySelectorAll("[role='checkbox'][aria-checked='true']"),
      )) {
        const text = `${textOf(widget)} ${widget.getAttribute("aria-label") || ""}`;
        if (matches(text)) return true;
      }
      return false;
    }, humanCheckboxLabels())
    .catch(() => false);
}

/**
 * Detects real human/bot checks. These must never be auto-solved; the caller
 * pauses or fails the run with a clear reason. Hidden invisible-CAPTCHA frames
 * are ignored, which avoids false positives on normal pages.
 */
export async function detectBlocked(page: Page): Promise<BlockedInfo> {
  if (page.isClosed()) return { blocked: false };

  for (const selector of CHALLENGE_SELECTORS) {
    const candidate = page.locator(selector).first();
    if (await candidate.isVisible().catch(() => false)) {
      return { blocked: true, reason: "Human verification detected" };
    }
  }

  const hasTextChallenge = async (): Promise<boolean> => {
    const title = await page.title().catch(() => "");
    const bodyText = await page
      .locator("body")
      .innerText({ timeout: 1500 })
      .catch(() => "");
    const haystack = `${title}\n${bodyText}`;
    return CHALLENGE_TEXT_PATTERNS.some((pattern) => pattern.test(haystack));
  };

  if (await hasTextChallenge()) {
    if (await hasCheckedHumanCheckbox(page)) return { blocked: false };
    return { blocked: true, reason: "Human verification page detected" };
  }

  return { blocked: false };
}