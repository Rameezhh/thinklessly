import type { Page } from "playwright";
import type { Step } from "@shared/definition";
import {
  CHALLENGE_SELECTORS,
  continueLabelsFor,
  isDangerousLabel,
  looksLikeChallenge,
} from "@shared/obstructions";
import { dismissOverlay } from "./obstruction-actions";
import { findFloatingOverlay, findKnownOverlay } from "./obstruction-find";
import { dismissPageCheckboxes } from "./obstruction-human";
import { clickOnce, isVisible, pickControl } from "./obstruction-helpers";
import type { Control, Log, ObstructionOptions, ObstructionResult } from "./obstruction-types";

export type { Log, ObstructionOptions, ObstructionResult } from "./obstruction-types";

const handledDialogs = new WeakSet<Page>();

/** Auto-dismisses native alert/confirm dialogs and accepts beforeunload navigations. */
export function registerDialogHandler(page: Page, log: Log): void {
  if (handledDialogs.has(page)) return;
  handledDialogs.add(page);
  page.on("dialog", (dialog) => {
    void (async () => {
      try {
        const type = dialog.type();
        if (type === "beforeunload") await dialog.accept();
        else await dialog.dismiss();
        await log("info", `Dismissed native ${type} dialog`, undefined);
      } catch {
        // A dialog that already closed is not an error.
      }
    })();
  });
}

/** True when the step deliberately interacts with a dialog, overlay, or close control. */
export function stepTargetsObstruction(step: Step): boolean {
  if (!("selectors" in step) || !step.selectors) return false;
  const haystack = step.selectors
    .map((selector) => `${selector.kind} ${selector.value} ${selector.name ?? ""}`)
    .join(" ")
    .toLowerCase();
  return /(overlay|modal|backdrop|dialog|popup|close|dismiss)/.test(haystack);
}

const PAGE_INTERSTITIAL =
  /before you (continue|proceed)|continue (shopping|to the site|to amazon)|choose your (region|country|location)|select your (region|country|location)|you are about to leave|age verification|are you (18|over 18)/i;

/**
 * Cheap gate that avoids the full per-step overlay scan (5 passes x frames x
 * elementsFromPoint grid) when the page clearly has nothing to dismiss.
 * Conservative: only skips when the main frame is clean and there are no child
 * frames that could host a consent manager.
 */
async function hasObstructionCandidate(page: Page, body: string): Promise<boolean> {
  if (page.isClosed()) return false;
  if (PAGE_INTERSTITIAL.test(body) || looksLikeChallenge(body)) return true;

  const quick = await page
    .evaluate((selectors) => {
      for (const selector of selectors) {
        let nodes: Element[] = [];
        try {
          nodes = Array.from(document.querySelectorAll(selector)).slice(0, 4);
        } catch {
          continue;
        }
        for (const node of nodes) {
          const rect = node.getBoundingClientRect();
          const style = window.getComputedStyle(node);
          if (rect.width > 100 && rect.height > 30 && style.display !== "none" && style.visibility !== "hidden") {
            return true;
          }
        }
      }

      // One-point floating-layer probe catches custom overlays with no known
      // class/id without paying for the full 3x3 grid on every step.
      const x = window.innerWidth / 2;
      const y = window.innerHeight / 2;
      for (const element of document.elementsFromPoint(x, y)) {
        if (element === document.documentElement || element === document.body) continue;
        const rect = element.getBoundingClientRect();
        const style = window.getComputedStyle(element);
        if (style.display === "none" || style.visibility === "hidden") continue;
        if (Number.parseFloat(style.opacity || "1") === 0) continue;
        const cover = (rect.width * rect.height) / Math.max(1, window.innerWidth * window.innerHeight);
        const zIndex = Number.parseInt(style.zIndex || "0", 10) || 0;
        const floating = style.position === "fixed" || style.position === "absolute" || zIndex >= 50;
        if (
          floating &&
          cover >= 0.015 &&
          element.querySelector("button, a, [role='button'], input[type='submit']")
        ) {
          return true;
        }
      }

      return false;
    }, [
      "#onetrust-banner-sdk",
      "#onetrust-consent-sdk",
      "#CybotCookiebotDialog",
      ".qc-cmp2-container",
      ".osano-cm-window",
      "#didomi-host",
      "[role='dialog']",
      "[aria-modal='true']",
      "[id*='cookie' i]",
      "[class*='cookie' i]",
      "[class*='consent' i]",
      ...CHALLENGE_SELECTORS,
    ])
    .catch(() => true);
  if (quick) return true;

  const frames = page.frames().filter((frame) => !frame.isDetached() && frame !== page.mainFrame());
  return frames.length > 0;
}

/**
 * Handles full-page interstitials ("Continue shopping", region/age gates) that
 * are not wrapped in a floating overlay. Only clicks when exactly one visible
 * safe continue control exists, which keeps it from guessing.
 */
async function dismissPageInterstitial(
  page: Page,
  body: string,
  log: Log,
  stepId?: string,
): Promise<boolean> {
  if (!body || (!PAGE_INTERSTITIAL.test(body) && !looksLikeChallenge(body))) return false;

  const labels = [
    ...continueLabelsFor("interstitial"),
    ...continueLabelsFor("region"),
    ...continueLabelsFor("age"),
  ];
  const controls = page.locator(
    "button, a, [role='button'], input[type='submit'], input[type='button']",
  );
  const count = Math.min(await controls.count().catch(() => 0), 80);
  const matches: Control[] = [];

  for (let index = 0; index < count; index += 1) {
    const locator = controls.nth(index);
    if (!(await isVisible(locator))) continue;
    const label = await locator
      .evaluate((el) => {
        const input = el as HTMLInputElement;
        return ((el as HTMLElement).innerText || input.value || el.getAttribute("aria-label") || "")
          .replace(/\s+/g, " ")
          .trim()
          .slice(0, 120);
      })
      .catch(() => "");
    if (!label || isDangerousLabel(label)) continue;
    if (pickControl([{ locator, label }], labels)) matches.push({ locator, label });
    if (matches.length > 1) break;
  }

  if (matches.length !== 1) return false;
  if (!(await clickOnce(matches[0].locator))) return false;

  await log("info", `Dismissed page interstitial ("${matches[0].label}")`, stepId);
  await page.waitForTimeout(400);
  return true;
}

async function hasVisibleChallenge(page: Page): Promise<boolean> {
  if (page.isClosed()) return false;
  for (const selector of CHALLENGE_SELECTORS) {
    if (await page.locator(selector).first().isVisible().catch(() => false)) return true;
  }
  return false;
}

/**
 * Best-effort removal of unexpected overlays, modals, cookie banners, region
 * prompts and interstitials. Real human/CAPTCHA checks are reported instead of
 * clicked, so the caller can pause or fail with a clear reason.
 */
export async function dismissObstructions(
  page: Page,
  log: Log,
  stepId?: string,
  options: ObstructionOptions = {},
): Promise<ObstructionResult> {
  if (page.isClosed()) return { dismissed: false };

  const body = await page
    .locator("body")
    .innerText({ timeout: 800 })
    .catch(() => "");
  if (!(await hasObstructionCandidate(page, body))) return { dismissed: false };

  let dismissed = false;
  let challenge: string | undefined;

  for (let pass = 0; pass < 5; pass += 1) {
    // Cookie/consent managers often render inside an iframe, so scan frames as
    // well as the main document. The main frame is first.
    const frames = page
      .frames()
      .filter((frame) => !frame.isDetached() && (frame === page.mainFrame() || /^https?:/i.test(frame.url())))
      .slice(0, 6);

    let acted = false;
    for (const frame of frames) {
      const overlay = (await findKnownOverlay(frame)) ?? (await findFloatingOverlay(frame));
      if (!overlay) continue;

      const result = await dismissOverlay(page, overlay, log, stepId, options);
      if (result.challenge) {
        // Keep scanning: a safe "Continue shopping" gate may sit on top of the
        // challenge. Only report the challenge after everything else failed.
        challenge = challenge ?? result.challenge;
        continue;
      }
      if (!result.dismissed) continue;

      dismissed = true;
      acted = true;
      break;
    }

    if (!acted) break;
    await page.waitForTimeout(120);
  }

  // Standalone "I am human" / "not a robot" checkboxes on the main page (not
  // wrapped in an overlay). Check them first, then press their Continue button,
  // so simple bot-verification gates never stop the run.
  if (await dismissPageCheckboxes(page, log, stepId)) dismissed = true;

  if (await dismissPageInterstitial(page, body, log, stepId)) dismissed = true;

  if (challenge && (await hasVisibleChallenge(page))) {
    return { dismissed, challenge };
  }

  return { dismissed };
}
