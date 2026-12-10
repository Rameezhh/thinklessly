import type { Page } from "playwright";
import { detectBlocked } from "../worker/runner/blocked";
import { dismissObstructions, type Log, type ObstructionOptions } from "../worker/runner/obstruction";

export type BlockerOutcome = { ok: true; dismissed: boolean } | { ok: false; needsHuman: string };

/** Reuses the runner's obstruction ladder, then reports genuine human checks. */
export async function handleBlockers(
  page: Page,
  log: Log,
  stepId: string | undefined,
  options: ObstructionOptions = {},
): Promise<BlockerOutcome> {
  const cleared = await dismissObstructions(page, log, stepId, options).catch(() => ({
    dismissed: false,
    challenge: undefined,
  }));
  if (cleared.challenge) return { ok: false, needsHuman: cleared.challenge };

  const blocked = await detectBlocked(page);
  if (blocked.blocked) return { ok: false, needsHuman: blocked.reason ?? "Human verification required" };
  return { ok: true, dismissed: cleared.dismissed };
}