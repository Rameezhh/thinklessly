import type { Locator } from "playwright";

export type PrunedElement = {
  index: number;
  path: string;
  tag: string;
  role: string;
  name: string;
  text: string;
  type: string;
  disabled: boolean;
};

export type TableColumn = {
  name: string;
  type: "string" | "number" | "currency" | "date" | "boolean" | "status" | "url";
};

export type TableInfo = {
  path: string;
  bodySelector: string;
  headers: string[];
  columns: TableColumn[];
  sampleRows: string[][];
  rowCount: number;
  sortableHeaders: string[];
  filterControls: string[];
  pagination: { mode: "next_button" | "infinite" | "none"; nextPath?: string };
};

export type PruneResult = {
  url: string;
  title: string;
  elements: PrunedElement[];
  tables: TableInfo[];
  estimatedTokens: number;
};

export type AgentAction =
  | "click"
  | "type"
  | "select"
  | "upload"
  | "press"
  | "hover"
  | "wait"
  | "scroll"
  | "extract"
  | "done"
  | "fail";

export type Decision = {
  action: AgentAction;
  element?: number;
  value?: string;
  reason: string;
};

export type AgentStepRecord = {
  step: number;
  action: AgentAction;
  element?: number;
  layer: string;
  verified: boolean;
  reason: string;
};

export type ResolvedElement = {
  locator: Locator;
  layer: "saved" | "rules" | "embedding" | "llm";
  confidence: number;
  /** The winning selector path, so it can be learned back into the step. */
  selector?: string;
};

export type GoalRunResult = {
  status: "SUCCESS" | "FAILED" | "NEEDS_HUMAN";
  steps: AgentStepRecord[];
  error?: string;
  outputs?: Record<string, unknown>;
};

export type ModelPriority = "live" | "api";