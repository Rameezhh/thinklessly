import type { Page } from "playwright";
import { patchKeepNames } from "./page-eval";

function cap(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

/**
 * Resolves once the DOM has been quiet for `quietMs`, or at `timeoutMs`. This is
 * condition-based: a page that stops mutating is observed immediately instead
 * of always paying a fixed sleep.
 */
async function waitForDomQuiet(page: Page, timeoutMs: number, quietMs: number): Promise<void> {
  await patchKeepNames(page);
  await page
    .evaluate(
      ({ timeout, quiet }) =>
        new Promise<void>((resolve) => {
          let done = false;
          let quietTimer: ReturnType<typeof setTimeout> | undefined;

          function finish() {
            if (done) return;
            done = true;
            observer.disconnect();
            if (quietTimer) clearTimeout(quietTimer);
            clearTimeout(maxTimer);
            resolve();
          }

          const observer = new MutationObserver(() => {
            if (quietTimer) clearTimeout(quietTimer);
            quietTimer = setTimeout(finish, quiet);
          });

          const maxTimer = setTimeout(finish, timeout);
          observer.observe(document.documentElement, {
            childList: true,
            subtree: true,
            attributes: true,
            characterData: true,
          });
          quietTimer = setTimeout(finish, quiet);
        }),
      { timeout: timeoutMs, quiet: quietMs },
    )
    .catch(() => undefined);
}

/**
 * Settles on whichever completes first: the browser's network-idle signal or a
 * quiet DOM. A page with long-lived connections therefore never blocks the run.
 */
async function settle(page: Page, timeoutMs: number): Promise<void> {
  if (page.isClosed()) return;
  await Promise.race([
    page.waitForLoadState("networkidle", { timeout: timeoutMs }).catch(() => undefined),
    waitForDomQuiet(page, cap(timeoutMs, 300, 1500), 150),
  ]);
}

/** Waits for a navigation to settle without a fixed trailing sleep. */
export async function settleAfterNavigation(page: Page, timeoutMs: number): Promise<void> {
  if (page.isClosed()) return;
  const timeout = cap(timeoutMs, 1000, 15000);
  await page.waitForLoadState("domcontentloaded", { timeout }).catch(() => undefined);
  await page.waitForLoadState("load", { timeout: cap(timeout, 500, 5000) }).catch(() => undefined);
  await settle(page, timeout);
}

/** Waits briefly for a click/fill to produce a navigation or DOM update. */
export async function settleAfterAction(page: Page, timeoutMs: number): Promise<void> {
  if (page.isClosed()) return;
  await settle(page, cap(timeoutMs, 500, 2500));
}

/**
 * Before reading data, prefer a real network-idle signal over the shorter
 * DOM-quiet race. SPAs often paint a "No data" placeholder first and fill the
 * table from a fetch afterwards, so racing on DOM quiet captures the empty
 * state. Bounded so pages with long-lived connections never hang.
 */
export async function settleBeforeExtract(page: Page, timeoutMs: number): Promise<void> {
  if (page.isClosed()) return;
  const timeout = cap(timeoutMs, 1000, 6000);
  await page.waitForLoadState("networkidle", { timeout }).catch(() => undefined);
  await waitForDomQuiet(page, cap(timeout, 300, 1500), 200);
}
