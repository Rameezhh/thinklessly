import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import type { Browser, BrowserContext, Page } from "playwright";
import { agentConfig } from "@shared/agent-config";
import { resilienceSettings, stepCriticality, type Step } from "@shared/definition";
import { createAgentClient } from "../../agent/index";
import { analyzePlan } from "../../agent/planner";
import { hasDetour, runPilot } from "../../agent/supervisor";
import type { ModelClient } from "../../agent/model-client";
import type { OutputMeta } from "@shared/normalize";
import type { RunTrace, StepTrace } from "@shared/trace";
import { redactSecrets } from "@shared/redact";
import { openBrowser, wipeProfile, type BrowserSession } from "../browser/launch";
import { NetworkCollector } from "../network/collector";
import { detectBlocked } from "./blocked";
import { dismissObstructions, registerDialogHandler, stepTargetsObstruction } from "./obstruction";
import { executeStep } from "./steps";
import type { RunArtifactInfo, RunOptions, RunResult, StepContext, StepTiming } from "./types";

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** The output key a step writes, if it collects data (the automation's goal). */
function resultKeyOf(step: Step): string | undefined {
  if (step.type === "extract" || step.type === "extractApi" || step.type === "intent") {
    return step.outputKey;
  }
  if (step.type === "extractStructured") return step.root.key;
  return undefined;
}

async function captureFailureScreenshot(
  page: Page,
  runDir: string,
  artifacts: RunArtifactInfo[],
  stepId?: string,
): Promise<void> {
  try {
    if (page.isClosed()) return;
    await mkdir(runDir, { recursive: true });
    const safeStep = (stepId ?? "run").replace(/[^a-zA-Z0-9._-]/g, "_");
    const name = `failure-${safeStep}-${Date.now()}.png`;
    const path = join(runDir, name);
    await page.screenshot({ path, fullPage: true });
    artifacts.push({ kind: "SCREENSHOT", path, name });
  } catch {
    // Failure screenshots are best-effort only.
  }
}

export async function runAutomation(options: RunOptions): Promise<RunResult> {
  const { definition, inputs, secrets, runDir, onLog, shouldCancel } = options;
  const headless = options.headless ?? false;
  const settings = definition.settings;
  const resilience = resilienceSettings(settings);
  const obstructionOptions = {
    allowContinue: resilience.allowContinue,
    allowAcceptConsent: resilience.allowAcceptConsent,
  };
  const outputs: Record<string, unknown> = {};
  const meta: Record<string, OutputMeta> = {};
  const artifacts: RunArtifactInfo[] = [];
  const timings: StepTiming[] = [];
  const trace: RunTrace = { steps: [] };

  const traceFor = (step: Step): StepTrace => {
    let entry = trace.steps.find((item) => item.stepId === step.id);
    if (!entry) {
      entry = { stepId: step.id, type: step.type, status: "ok" };
      trace.steps.push(entry);
    }
    return entry;
  };

  const humanHelpResult = (reason: string, stepId: string): RunResult => {
    if (!settings.allowHumanHelp) {
      throw new Error(`${reason}. Human help is disabled for this automation.`);
    }
    return { status: "NEEDS_HUMAN", outputs, meta, artifacts, timings, trace, error: reason, failedStepId: stepId };
  };

  const log = async (level: "info" | "warn" | "error", message: string, stepId?: string) => {
    try {
      await onLog?.({ level, message: redactSecrets(message, secrets), stepId });
    } catch {
      // Logging must never crash the run.
    }
  };

  await mkdir(runDir, { recursive: true });

  let browser: Browser | undefined;
  let context: BrowserContext | undefined;
  let session: BrowserSession | undefined;
  let page: Page | undefined;
  let network: NetworkCollector | undefined;
  let currentStepId: string | undefined;
  let timedOut = false;
  let networkCursor = Date.now();

  const overallTimer = setTimeout(() => {
    timedOut = true;
    void context?.close().catch(() => undefined);
  }, settings.runTimeoutMs);

  try {
    session = await openBrowser({
      headless,
      profileKey: options.profileKey,
      shared: options.sharedBrowser,
      blockAssets: options.blockAssets,
      keepSession: options.keepSession,
      viewport: settings.viewport,
      userAgent: settings.userAgent,
      locale: settings.locale,
      timezone: settings.timezone,
    });
    browser = session.browser;
    context = session.context;
    page = context.pages()[0] ?? (await context.newPage());
    page.setDefaultTimeout(settings.stepTimeoutMs);
    registerDialogHandler(page, log);
    network = new NetworkCollector(context);

    await log("info", `Browser started (${headless ? "headless" : "visible"})`);

    const enabledSteps = definition.steps.filter((step) => step.enabled);
    const resultSteps = enabledSteps.filter((step) => resultKeyOf(step) !== undefined);
    // Read the user's objective + the recorded flow into a plan the AI follows.
    const plan = analyzePlan(definition.intent ?? "", enabledSteps);
    const pilotObjective = [definition.intent ?? "", plan.text].filter(Boolean).join("\n\n");

    // Mid-run AI pilot: set up the model once and keep a per-run action budget.
    const pilotCfg = agentConfig();
    let pilotClient: ModelClient | null = null;
    let pilotBudget = 0;
    if (pilotCfg.pilotEnabled) {
      const client = createAgentClient(pilotCfg);
      const health = await client.health().catch(() => ({ ok: false, latencyMs: 0 }));
      if (health.ok) {
        pilotClient = client;
        pilotBudget = 8;
      } else {
        await log("warn", "AI pilot is enabled but the local model is not reachable; continuing without it.");
      }
    }
    const reviewMode = Boolean(definition.aiReview?.pending);
    if (reviewMode && pilotClient) {
      pilotBudget = Math.max(pilotBudget, 16);
      await log("info", "AI review run: the assistant will watch the flow and validate each step.");
    }

    await log("info", `Starting run with ${enabledSteps.length} enabled step(s)`);
    if (pilotCfg.pilotEnabled) await log("info", `AI plan:\n${plan.text}`);

    for (const step of enabledSteps) {
      if (timedOut) break;
      currentStepId = step.id;
      const stepTrace = traceFor(step);

      if (shouldCancel && (await shouldCancel())) {
        await log("warn", "Run cancelled by request", step.id);
        return { status: "CANCELLED", outputs, meta, artifacts, timings, error: "Run cancelled" };
      }

      await log("info", `Step ${step.id}: ${step.label ?? step.type}`, step.id);

      if (step.type !== "extractApi") networkCursor = Date.now();

      const stepContext: StepContext = {
        page,
        definition,
        settings,
        inputs,
        secrets,
        outputs,
        meta,
        artifacts,
        runDir,
        timeout: step.timeoutMs ?? settings.stepTimeoutMs,
        log,
        network,
        networkCursor,
        trace: stepTrace,
      };

      if (resilience.autoDismiss && !stepTargetsObstruction(step)) {
        const cleared = await dismissObstructions(page, log, step.id, obstructionOptions).catch(() => ({
          dismissed: false,
          challenge: undefined,
        }));
        if (cleared.challenge) {
          await log("warn", `${cleared.challenge}. Human help is required.`, step.id);
          return humanHelpResult(cleared.challenge, step.id);
        }
      }

      // AI pilot: if something unexpected is on screen, analyze and handle it first.
      if (pilotClient && pilotBudget > 0 && !stepTargetsObstruction(step)) {
        const detour = await hasDetour(page).catch(() => false);
        if (detour) {
          pilotBudget -= 1;
          const outcome = await runPilot({
            page,
            objective: pilotObjective,
            context: `About to run step "${step.label ?? step.type}" (${step.type}).`,
            client: pilotClient,
            config: pilotCfg,
            log: (entry) => log(entry.level, entry.message, entry.stepId ?? step.id),
            stepId: step.id,
          }).catch(() => null);
          if (outcome?.acted) {
            await log(
              "info",
              `AI handled an unexpected screen (${outcome.actions} action${outcome.actions === 1 ? "" : "s"}) before this step.`,
              step.id,
            );
            if (outcome.details.length > 0) {
              stepTrace.aiActions = [...(stepTrace.aiActions ?? []), ...outcome.details];
            }
          }
        }
      }

      let attempt = 0;
      for (;;) {
        const stepStarted = Date.now();
        try {
          const outcome = await executeStep(step, stepContext);
          timings.push({ stepId: step.id, type: step.type, ms: Date.now() - stepStarted });

          if (outcome.blocked?.blocked) {
            // Clear popups/interstitials first. A "Continue shopping" gate can
            // look like a bot check until it is dismissed.
            if (resilience.autoDismiss) {
              const cleared = await dismissObstructions(page, log, step.id, obstructionOptions).catch(() => ({
                dismissed: false,
                challenge: undefined,
              }));
              if (cleared.dismissed) {
                const recheck = await detectBlocked(page);
                if (!recheck.blocked) {
                  await log("info", "Cleared the blocking page; continuing.", step.id);
                  break;
                }
              }
              if (cleared.challenge) {
                await log("warn", `${cleared.challenge}. Human help is required.`, step.id);
                return humanHelpResult(cleared.challenge, step.id);
              }
            }
            const reason = outcome.blocked.reason ?? "Human verification required";
            await log("warn", `${reason}.`, step.id);
            return humanHelpResult(reason, step.id);
          }

          stepTrace.status = "ok";
          const resultKey = resultKeyOf(step);
          if (resultKey && outputs[resultKey] !== undefined) stepTrace.producedOutput = true;
          await log("info", `Step ${step.id}: done`, step.id);
          break;
        } catch (error) {
          const message = redactSecrets(errorMessage(error), secrets);

          // Try the safe dismissals before reporting any human-verification
          // page, so a simple "Continue shopping" or "I am human" gate never
          // ends the run.
          if (attempt === 0 && resilience.autoDismiss) {
            const cleared = await dismissObstructions(page, log, step.id, obstructionOptions).catch(() => ({
              dismissed: false,
              challenge: undefined,
            }));
            if (cleared.challenge) {
              await log("warn", `${cleared.challenge}. Human help is required.`, step.id);
              return humanHelpResult(cleared.challenge, step.id);
            }
            if (cleared.dismissed) {
              await log("warn", "Cleared an unexpected popup; retrying the step.", step.id);
              attempt += 1;
              continue;
            }
          }

          const blocked = await detectBlocked(page);
          if (blocked.blocked) {
            const reason = blocked.reason ?? "Human verification required";
            await log("warn", `${reason}.`, step.id);
            return humanHelpResult(reason, step.id);
          }

          const criticality = stepCriticality(step);

          // AI pilot: only when a real dialog/overlay is present, or the failed
          // step is required. Benign "preferred" failures skip fast (no slow
          // model call), which is what let runs stall/retry.
          if (pilotClient && pilotBudget > 0) {
            const detour = await hasDetour(page).catch(() => false);
            if (detour || criticality === "required") {
              pilotBudget -= 1;
              const outcome = await runPilot({
                page,
                objective: pilotObjective || "Complete the automation and collect the requested data.",
                context: `Step "${step.label ?? step.type}" (${step.type}) failed on ${page.url()}: ${message}. Look at the dialog/page, understand what is required, and take a different action if one approach did not work.`,
                client: pilotClient,
                config: pilotCfg,
                log: (entry) => log(entry.level, entry.message, entry.stepId ?? step.id),
                stepId: step.id,
              }).catch(() => null);
              if (outcome?.acted) {
                await log(
                  "warn",
                  `AI acted after a failure (${outcome.actions} action${outcome.actions === 1 ? "" : "s"}); retrying the step.`,
                  step.id,
                );
                if (outcome.details.length > 0) {
                  stepTrace.aiActions = [...(stepTrace.aiActions ?? []), ...outcome.details];
                }
                attempt += 1;
                continue;
              }
            }
          }

          if (criticality !== "required") {
            stepTrace.status = "skipped";
            await log("warn", `${criticality} step failed and was skipped: ${message}`, step.id);
            break;
          }

          // The main goal is the data. If every result step already produced
          // output, a later failing step is a distraction, not a reason to fail.
          const goalMet =
            resultSteps.length > 0 &&
            resultSteps.every((entry) => {
              const key = resultKeyOf(entry);
              return key !== undefined && outputs[key] !== undefined;
            });
          if (goalMet) {
            stepTrace.status = "skipped";
            await log("warn", `Goal data already collected; skipping the failing step: ${message}`, step.id);
            break;
          }

          stepTrace.status = "failed";
          timings.push({ stepId: step.id, type: step.type, ms: Date.now() - stepStarted });
          throw new Error(`Step "${step.id}" failed: ${message}`);
        }
      }
    }

    if (timedOut) {
      return {
        status: "FAILED",
        outputs,
        meta,
        artifacts,
        timings,
        trace,
        error: `Run timed out after ${settings.runTimeoutMs}ms`,
        failedStepId: currentStepId,
      };
    }

    await log("info", "Run completed successfully");
    return { status: "SUCCESS", outputs, meta, artifacts, timings, trace };
  } catch (error) {
    if (timedOut) {
      return {
        status: "FAILED",
        outputs,
        meta,
        artifacts,
        timings,
        trace,
        error: `Run timed out after ${settings.runTimeoutMs}ms`,
        failedStepId: currentStepId,
      };
    }

    if (page && !page.isClosed()) {
      await captureFailureScreenshot(page, runDir, artifacts, currentStepId);
    }

    const message = redactSecrets(errorMessage(error), secrets);
    await log("error", message, currentStepId);
    return { status: "FAILED", outputs, meta, artifacts, timings, trace, error: message, failedStepId: currentStepId };
  } finally {
    clearTimeout(overallTimer);
    network?.dispose();
    if (session) {
      await session.close();
    } else if (browser) {
      await browser.close().catch(() => undefined);
    }
    // Ephemeral by default: no cookies, localStorage or auth tokens survive.
    await wipeProfile(options.profileKey);
  }
}
