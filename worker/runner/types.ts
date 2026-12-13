import type { Page } from "playwright";
import type { AutomationDefinition, Settings } from "@shared/definition";
import type { OutputMeta } from "@shared/normalize";
import type { RunTrace, StepTrace } from "@shared/trace";
import type { NetworkCollector } from "../network/collector";

export type RunStatus = "SUCCESS" | "FAILED" | "NEEDS_HUMAN" | "CANCELLED";
export type LogLevel = "info" | "warn" | "error";

export type LogEntry = {
  level: LogLevel;
  message: string;
  stepId?: string;
};

export type LogFn = (entry: LogEntry) => void | Promise<void>;

export type RunArtifactInfo = {
  kind: "SCREENSHOT" | "FILE";
  path: string;
  name: string;
};

export type StepTiming = { stepId: string; type: string; ms: number };

export type RunResult = {
  status: RunStatus;
  outputs: Record<string, unknown>;
  meta: Record<string, OutputMeta>;
  error?: string;
  failedStepId?: string;
  message?: string;
  artifacts: RunArtifactInfo[];
  timings: StepTiming[];
  /** Per-step evidence for the distiller (heals, AI actions, outcomes). */
  trace?: RunTrace;
};

export type RunOptions = {
  definition: AutomationDefinition;
  inputs: Record<string, unknown>;
  secrets: Record<string, string>;
  runDir: string;
  onLog?: LogFn;
  headless?: boolean;
  profileKey?: string;
  sharedBrowser?: boolean;
  blockAssets?: boolean;
  /** Persist browser storage to disk. Default false: the run is ephemeral. */
  keepSession?: boolean;
  shouldCancel?: () => boolean | Promise<boolean>;
};

export type StepContext = {
  page: Page;
  definition: AutomationDefinition;
  settings: Settings;
  inputs: Record<string, unknown>;
  secrets: Record<string, string>;
  outputs: Record<string, unknown>;
  meta: Record<string, OutputMeta>;
  artifacts: RunArtifactInfo[];
  runDir: string;
  timeout: number;
  network?: NetworkCollector;
  networkCursor?: number;
  /** Mutable per-step evidence; the runner records heals/AI actions into it. */
  trace: StepTrace;
  log: (level: LogLevel, message: string, stepId?: string) => Promise<void>;
};
