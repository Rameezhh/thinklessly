import type { Page } from "playwright";
import { humanCheckboxLabels, isDangerousLabel } from "@shared/obstructions";
import { clickOnce, isVisible } from "./obstruction-helpers";
import type { Log } from "./obstruction-types";
import { patchKeepNames } from "./page-eval";

const HUMAN_CONTINUE_LABELS = [
  "continue",
  "continue to site",
  "continue to website",
  "go to site",
  "verify",
  "confirm",
];

type HumanCheckState = { label: string; checked: boolean; clicked: boolean };

/**
 * Finds a standalone human-checkbox even when the native input is visually
 * hidden behind a custom widget, then checks it. Sites such as Amazon hide the
 * real checkbox and require clicking the surrounding label/container.
 */
async function clickHumanCheckbox(page: Page): Promise<HumanCheckState | null> {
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
        if (!text) return false;
        return labels.some((wanted) => {
          const target = normalize(wanted);
          return text === target || text.includes(target);
        });
      }

      function visible(element: Element): boolean {
        try {
          const rect = element.getBoundingClientRect();
          const style = window.getComputedStyle(element);
          return (
            rect.width > 1 &&
            rect.height > 1 &&
            style.display !== "none" &&
            style.visibility !== "hidden" &&
            Number(style.opacity || "1") > 0
          );
        } catch {
          return false;
        }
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
        const labelledBy = input.getAttribute("aria-labelledby");
        if (labelledBy) {
          for (const id of labelledBy.split(/\s+/)) {
            const target = document.getElementById(id);
            if (target) parts.push(textOf(target));
          }
        }
        try {
          for (const label of Array.from(input.labels ?? [])) parts.push(textOf(label));
        } catch {
          // `labels` can be unavailable on non-standard elements.
        }
        const wrapping = input.closest("label");
        if (wrapping) parts.push(textOf(wrapping));
        const container = input.closest(
          "[class*='checkbox' i], [role='checkbox'], [data-testid*='checkbox' i]",
        );
        if (container) parts.push(textOf(container));
        return parts.join(" ");
      }

      function clickableFor(input: HTMLInputElement): HTMLElement | null {
        const candidates: HTMLElement[] = [];
        try {
          for (const label of Array.from(input.labels ?? [])) candidates.push(label);
        } catch {
          // Ignore unsupported `labels`.
        }
        const wrapping = input.closest("label");
        if (wrapping) candidates.push(wrapping as HTMLElement);
        const container = input.closest(
          "[class*='checkbox' i], [role='checkbox'], [data-testid*='checkbox' i]",
        );
        if (container) candidates.push(container as HTMLElement);
        for (const candidate of candidates) if (visible(candidate)) return candidate;
        return visible(input) ? input : null;
      }

      function click(element: HTMLElement): void {
        try {
          element.click();
        } catch {
          // Detached or disabled; the caller verifies the state afterwards.
        }
      }

      function forceChecked(input: HTMLInputElement): void {
        if (input.checked) return;
        input.checked = true;
        input.dispatchEvent(new Event("input", { bubbles: true }));
        input.dispatchEvent(new Event("change", { bubbles: true }));
      }

      for (const input of Array.from(
        document.querySelectorAll<HTMLInputElement>("input[type='checkbox']"),
      )) {
        const label = labelsFor(input);
        if (!matches(label)) continue;
        if (input.checked) return { label: label.slice(0, 120), checked: true, clicked: false };
        const target = clickableFor(input);
        if (target) click(target);
        if (!input.checked) click(input);
        if (!input.checked) forceChecked(input);
        return { label: label.slice(0, 120), checked: input.checked, clicked: true };
      }

      for (const widget of Array.from(
        document.querySelectorAll("[role='checkbox'], label, [class*='checkbox' i]"),
      )) {
        if (!visible(widget)) continue;
        const label = textOf(widget);
        if (!matches(label)) continue;
        const checked =
          widget.getAttribute("aria-checked") === "true" ||
          Boolean(widget.querySelector("input[type='checkbox']:checked"));
        if (!checked) click(widget as HTMLElement);
        return { label: label.slice(0, 120), checked, clicked: !checked };
      }

      return null;
    }, humanCheckboxLabels())
    .catch(() => null);
}

/** Clicks Continue/Verify once the human checkbox has enabled it. */
async function clickHumanContinue(page: Page, log: Log, stepId?: string): Promise<boolean> {
  const controls = page.locator(
    "button, input[type='submit'], input[type='button'], [role='button']",
  );
  const deadline = Date.now() + 3000;

  while (Date.now() < deadline) {
    const count = Math.min(await controls.count().catch(() => 0), 80);
    for (let index = 0; index < count; index += 1) {
      const control = controls.nth(index);
      if (!(await isVisible(control))) continue;
      const label = await control
        .evaluate((el) => {
          const input = el as HTMLInputElement;
          return ((el as HTMLElement).innerText || input.value || el.getAttribute("aria-label") || "")
            .replace(/\s+/g, " ")
            .trim()
            .slice(0, 120);
        })
        .catch(() => "");
      if (!label || isDangerousLabel(label)) continue;
      const normalized = label.toLowerCase();
      const wanted = HUMAN_CONTINUE_LABELS.some((candidate) => {
        return normalized === candidate || normalized.startsWith(`${candidate} `);
      });
      if (!wanted) continue;
      const disabled = await control.isDisabled().catch(() => false);
      const ariaDisabled = await control.getAttribute("aria-disabled").catch(() => null);
      if (disabled || ariaDisabled === "true") continue;
      if (!(await clickOnce(control))) continue;

      await log("info", `Clicked human-verification Continue ("${label}")`, stepId);
      await page.waitForTimeout(500);
      return true;
    }
    await page.waitForTimeout(200);
  }

  return false;
}

export async function dismissPageCheckboxes(
  page: Page,
  log: Log,
  stepId?: string,
): Promise<boolean> {
  if (page.isClosed()) return false;

  const state = await clickHumanCheckbox(page);
  if (!state) return false;

  await page.waitForTimeout(250);
  if (state.clicked) {
    await log("info", `Checked human-verification checkbox ("${state.label}")`, stepId);
  } else {
    await log("info", `Human-verification checkbox was already checked ("${state.label}")`, stepId);
  }

  const continued = await clickHumanContinue(page, log, stepId);
  if (continued) {
    await page.waitForLoadState("domcontentloaded", { timeout: 4000 }).catch(() => undefined);
  }
  return state.clicked || continued;
}
