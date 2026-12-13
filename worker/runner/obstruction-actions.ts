import type { Locator, Page } from "playwright";
import {
  CLOSE_SELECTORS,
  consentContinueLabels,
  continueLabelsFor,
  dismissLabelsFor,
  genericDismissLabels,
  isDangerousLabel,
  type ObstructionKind,
} from "@shared/obstructions";
import {
  clickOnce,
  isVisible,
  overlayChallenge,
  overlayControls,
  pickControl,
} from "./obstruction-helpers";
import type { Log, ObstructionOptions, ObstructionResult, Overlay } from "./obstruction-types";

/** Selectable "choice" controls inside a dialog (tills, regions, options, tiles). */
const CHOICE_SELECTORS = [
  "input[type='radio']",
  "[role='radio']",
  "[role='option']",
  "[role='menuitemradio']",
  "[class*='ant-radio' i]",
  "[class*='radio' i]",
  "[class*='till' i]",
  "[class*='register' i]",
  "[class*='terminal' i]",
  "[class*='option' i]",
  "[class*='tile' i]",
];

async function isChosen(node: Locator): Promise<boolean> {
  return node
    .evaluate((el) => {
      const input = el as HTMLInputElement;
      const classes = (el.getAttribute("class") ?? "").toLowerCase();
      return (
        input.checked === true ||
        el.getAttribute("aria-checked") === "true" ||
        el.getAttribute("aria-selected") === "true" ||
        /(checked|selected|active|chosen)/.test(classes)
      );
    })
    .catch(() => false);
}

/**
 * Picks the first option in a dialog that requires a choice before its confirm
 * button works (for example "select a till, then Continue"). Radios/options are
 * preferred; checkboxes are ignored so consent toggles are never touched.
 */
async function selectFirstChoice(overlay: Locator): Promise<boolean> {
  for (const selector of CHOICE_SELECTORS) {
    const nodes = overlay.locator(selector);
    const count = Math.min(await nodes.count().catch(() => 0), 20);
    for (let index = 0; index < count; index += 1) {
      const node = nodes.nth(index);
      if (!(await isVisible(node))) continue;
      if (await isChosen(node)) return false; // a choice is already made
      if (await clickOnce(node)) return true;
    }
  }

  // Plain clickable rows (e.g. a till list) that only signal via cursor:pointer.
  // Buttons/links are excluded so actions like Logout/Decline are never chosen.
  const generic = overlay.locator("li, [tabindex], [class*='item' i], [class*='row' i], div, span");
  const count = Math.min(await generic.count().catch(() => 0), 40);
  for (let index = 0; index < count; index += 1) {
    const node = generic.nth(index);
    if (!(await isVisible(node))) continue;
    if (await isChosen(node)) return false;
    const info = await node
      .evaluate((el) => {
        const style = window.getComputedStyle(el);
        const tag = el.tagName.toLowerCase();
        const rect = el.getBoundingClientRect();
        return {
          pointer: style.cursor === "pointer",
          tag,
          hasChildChoice: Boolean(el.querySelector("input[type='radio'],[role='radio'],[role='option']")),
          text: ((el as HTMLElement).innerText || el.textContent || "").replace(/\s+/g, " ").trim(),
          width: rect.width,
          height: rect.height,
        };
      })
      .catch(() => null);
    if (!info || info.hasChildChoice) continue;
    if (!info.pointer && info.tag !== "li") continue;
    if (!info.text || info.width < 60 || info.height < 14 || info.height > 200) continue;
    if (isDangerousLabel(info.text) || /decline|reject|cancel|close|logout|delete|remove/i.test(info.text)) continue;
    if (await clickOnce(node)) return true;
  }

  return false;
}

async function hideBenignOverlay(overlay: Locator, kind: ObstructionKind): Promise<boolean> {
  if (kind !== "consent" && kind !== "newsletter" && kind !== "app") return false;
  const hasPassword = await overlay
    .evaluate((el) => Boolean(el.querySelector("input[type='password']")))
    .catch(() => true);
  if (hasPassword) return false;
  return overlay
    .evaluate((el) => {
      (el as HTMLElement).style.setProperty("display", "none", "important");
      return true;
    })
    .catch(() => false);
}

export async function dismissOverlay(
  page: Page,
  overlay: Overlay,
  log: Log,
  stepId: string | undefined,
  options: ObstructionOptions,
): Promise<ObstructionResult> {
  const challenge = await overlayChallenge(overlay.locator);
  if (challenge) {
    await log("warn", `Detected a ${overlay.kind} human check; leaving it for the user`, stepId);
    return { dismissed: false, challenge };
  }

  for (const selector of CLOSE_SELECTORS) {
    const control = overlay.locator.locator(selector).first();
    if (await clickOnce(control)) {
      await page.waitForTimeout(180);
      if (!(await isVisible(overlay.locator))) return { dismissed: true };
    }
  }

  const controls = await overlayControls(overlay.locator);
  const labelSets: string[][] = [dismissLabelsFor(overlay.kind), genericDismissLabels()];
  if (options.allowContinue !== false) labelSets.push(continueLabelsFor(overlay.kind));
  if (overlay.kind === "consent" && options.allowAcceptConsent) {
    labelSets.push(consentContinueLabels());
  }

  // Dialogs that require a choice before confirming (e.g. pick a till, then
  // Continue/Accept): select the first option, then click the confirm button.
  if (overlay.kind !== "consent") {
    const confirmLabels = [
      ...continueLabelsFor("interstitial"),
      "accept",
      "i accept",
      "agree",
      "i agree",
      "submit",
      "proceed",
      "confirm",
      "next",
      "ok",
      "got it",
    ];
    const confirm = pickControl(controls, confirmLabels);
    if (confirm && (await selectFirstChoice(overlay.locator))) {
      await log("info", `Selected the first option in the ${overlay.kind} dialog`, stepId);
      await page.waitForTimeout(250);
    }
    labelSets.push(confirmLabels);
  }

  for (const labels of labelSets) {
    const control = pickControl(controls, labels);
    if (!control) continue;
    if (await clickOnce(control.locator)) {
      await log("info", `Dismissed ${overlay.kind} overlay ("${control.label}")`, stepId);
      await page.waitForTimeout(220);
      if (!(await isVisible(overlay.locator))) return { dismissed: true };
    }
  }

  if (overlay.kind !== "consent") {
    try {
      await page.keyboard.press("Escape");
      await page.waitForTimeout(200);
    } catch {
      // Keyboard may be unavailable on a closed page.
    }
    if (!(await isVisible(overlay.locator))) {
      await log("info", `Dismissed ${overlay.kind} overlay (Escape)`, stepId);
      return { dismissed: true };
    }
  }

  if (await hideBenignOverlay(overlay.locator, overlay.kind)) {
    await log("info", `Hid ${overlay.kind} overlay (no usable dismiss control)`, stepId);
    return { dismissed: true };
  }

  return { dismissed: false };
}