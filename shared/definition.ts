import { z } from "zod";
import { normalizePlanSchema } from "./normalize/types";
import { intentSpecSchema } from "./intent-spec";
import { selectorsSchema, selectorSchema, type Selector } from "./selectors";

export { selectorsSchema, selectorSchema, type Selector };

export const fieldKeySchema = z
  .string()
  .min(1, "Field key is required")
  .regex(/^[a-z][a-z0-9_]*$/, "Field key must be snake_case (a-z, 0-9, _)");

export const outputKeySchema = z
  .string()
  .min(1, "Output key is required")
  .regex(/^[a-z][a-z0-9_]*$/, "Output key must be snake_case (a-z, 0-9, _)");

export function isHttpUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === "http:" || url.protocol === "https:";
  } catch {
    return false;
  }
}

const httpUrlSchema = z
  .string()
  .min(1, "URL is required")
  .refine(isHttpUrl, "URL must use http:// or https://");

const timeoutMsSchema = z.number().int().positive();

export const fieldSchema = z.object({
  key: fieldKeySchema,
  label: z.string().min(1, "Field label is required"),
  type: z.enum(["text", "password", "email", "number", "file", "select", "checkbox"]),
  secret: z.boolean().default(false),
  required: z.boolean().default(true),
  defaultValue: z.union([z.string(), z.number(), z.boolean()]).optional(),
  description: z.string().optional(),
});
export type Field = z.infer<typeof fieldSchema>;

export const fillValueSchema = z.discriminatedUnion("mode", [
  z.object({ mode: z.literal("literal"), text: z.string() }),
  z.object({ mode: z.literal("field"), key: fieldKeySchema }),
]);
export type FillValue = z.infer<typeof fillValueSchema>;

export const fieldRefSchema = z.object({ mode: z.literal("field"), key: fieldKeySchema });
export type FieldRef = z.infer<typeof fieldRefSchema>;

export const selectValueSchema = z.union([z.string(), fillValueSchema]);
export type SelectValue = z.infer<typeof selectValueSchema>;

export const checkValueSchema = z.union([z.boolean(), fieldRefSchema]);
export type CheckValue = z.infer<typeof checkValueSchema>;

export function valueFieldKey(value: FillValue | SelectValue | CheckValue): string | null {
  return typeof value === "object" && value !== null && "mode" in value && value.mode === "field"
    ? value.key
    : null;
}

export const criticalitySchema = z.enum(["required", "preferred", "optional"]);
export type Criticality = z.infer<typeof criticalitySchema>;

const stepBase = {
  id: z.string().min(1, "Step id is required"),
  enabled: z.boolean().default(true),
  label: z.string().optional(),
  timeoutMs: timeoutMsSchema.optional(),
  optional: z.boolean().default(false),
  /**
   * How hard the runner must try to complete this step. Inputs, selections,
   * URLs and extractions default to "required"; clicks default to "preferred"
   * so a renamed or missing button never aborts an otherwise healthy run.
   */
  criticality: criticalitySchema.optional(),
  /** Stable target identity used to merge repeated edits of the same element. */
  identity: z.string().max(300).optional(),
};

const gotoStepSchema = z.object({
  ...stepBase,
  type: z.literal("goto"),
  url: httpUrlSchema,
});

const clickStepSchema = z.object({
  ...stepBase,
  type: z.literal("click"),
  selectors: selectorsSchema,
});

const fillStepSchema = z.object({
  ...stepBase,
  type: z.literal("fill"),
  selectors: selectorsSchema,
  value: fillValueSchema,
  /** True when this step fills a credential/secret field. Never downgraded to a literal. */
  secret: z.boolean().optional(),
});

const selectStepSchema = z.object({
  ...stepBase,
  type: z.literal("select"),
  selectors: selectorsSchema,
  value: selectValueSchema,
});

const checkStepSchema = z.object({
  ...stepBase,
  type: z.literal("check"),
  selectors: selectorsSchema,
  checked: checkValueSchema,
});

const uploadStepSchema = z.object({
  ...stepBase,
  type: z.literal("upload"),
  selectors: selectorsSchema,
  fieldKey: fieldKeySchema,
});

const pressStepSchema = z.object({
  ...stepBase,
  type: z.literal("press"),
  selectors: selectorsSchema.optional(),
  key: z.string().min(1, "Key is required"),
});

const waitStepSchema = z.object({
  ...stepBase,
  type: z.literal("wait"),
  kind: z.enum(["ms", "selector", "url", "networkIdle"]),
  value: z.union([z.string(), z.number()]),
});

const extractStepSchema = z.object({
  ...stepBase,
  type: z.literal("extract"),
  selectors: selectorsSchema,
  attribute: z.string().min(1).default("text"),
  outputKey: outputKeySchema,
});

export type ExtractField =
  | { kind: "value"; key: string; selector: string; attribute: string; header?: string; column?: number }
  | { kind: "object"; key: string; selector?: string; fields: ExtractField[] }
  | { kind: "list"; key: string; selector: string; limit: number; fields: ExtractField[] };

export const extractFieldSchema: z.ZodType<ExtractField> = z.lazy(() =>
  z.discriminatedUnion("kind", [
    z.object({
      kind: z.literal("value"),
      key: outputKeySchema,
      selector: z.string().min(1).max(500),
      attribute: z.string().min(1).max(100).default("text"),
      header: z.string().max(200).optional(),
      column: z.number().int().nonnegative().optional(),
    }),
    z.object({
      kind: z.literal("object"),
      key: outputKeySchema,
      selector: z.string().min(1).max(500).optional(),
      fields: z.array(extractFieldSchema).min(1).max(100),
    }),
    z.object({
      kind: z.literal("list"),
      key: outputKeySchema,
      selector: z.string().min(1).max(500),
      limit: z.number().int().positive().max(2000).default(500),
      fields: z.array(extractFieldSchema).min(1).max(100),
    }),
  ]),
);

/**
 * Optional row filter applied after extraction (across pages). The value can be
 * a literal or come from a run-time field (for example a "Find" input).
 */
export const extractionFilterSchema = z.object({
  field: z.string().max(80).default("any"),
  valueFrom: z.enum(["field", "literal"]).default("field"),
  fieldKey: z.string().max(60).optional(),
  literal: z.string().max(200).optional(),
  op: z.enum(["contains", "equals", "startsWith"]).default("contains"),
  caseSensitive: z.boolean().default(false),
});
export type ExtractionFilter = z.infer<typeof extractionFilterSchema>;

const extractStructuredStepSchema = z.object({
  ...stepBase,
  type: z.literal("extractStructured"),
  selectors: selectorsSchema,
  root: extractFieldSchema,
  filter: extractionFilterSchema.optional(),
  /**
   * When set, the runner accumulates rows across pages (Next button, the
   * recorded `next` selectors, an infinite-scroll page, or a "load more"
   * control) and de-duplicates them.
   *
   * - `next_button` (default): click Next until no new rows appear.
   * - `scroll`: scroll (window and any inner scroll container) until the row
   *   count reaches `minRows`, stops growing, or `maxIterations` is hit.
   * - `load_more`: click a "Load more"/"Show more" control until done.
   */
  pagination: z
    .object({
      mode: z.enum(["next_button", "scroll", "load_more"]).optional(),
      next: selectorsSchema.optional(),
      maxPages: z.number().int().min(1).max(200).default(50),
      /** Scroll/load until at least this many rows are collected. */
      minRows: z.number().int().min(1).max(100000).optional(),
      /** Hard cap on scroll/load attempts (safety); defaults to 60 at run time. */
      maxIterations: z.number().int().min(1).max(1000).optional(),
      /** Stop after this many attempts with no new rows; defaults to 2 at run time. */
      stopWhenNoGrowth: z.number().int().min(1).max(20).optional(),
    })
    .optional(),
});

export const pathSegmentSchema = z.union([z.string().max(200), z.number().int()]);
export type PathSegment = z.infer<typeof pathSegmentSchema>;

export const apiFieldSchema = z.object({
  key: outputKeySchema,
  label: z.string().max(120).optional(),
  path: z.array(pathSegmentSchema).max(30).default([]),
  aliases: z.array(z.string().max(200)).max(30).default([]),
  source: z.enum(["api", "dom"]).default("api"),
  domSelector: z.string().max(500).optional(),
});
export type ApiField = z.infer<typeof apiFieldSchema>;

export const apiRequestSchema = z.object({
  method: z.enum(["GET", "POST", "PUT", "PATCH", "DELETE"]),
  url: z.string().min(1).max(4000),
  headers: z
    .array(z.object({ name: z.string().min(1).max(80), value: z.string().max(2000) }))
    .max(40)
    .default([]),
  body: z.string().max(200_000).optional(),
  bodyType: z.enum(["json", "form", "text"]).default("json"),
});
export type ApiRequest = z.infer<typeof apiRequestSchema>;

export const apiMatchSchema = z.object({
  method: z.string().min(1).max(10),
  pathname: z.string().max(2000),
  origin: z.string().max(300).optional(),
  query: z.record(z.string(), z.string()).default({}),
});
export type ApiMatch = z.infer<typeof apiMatchSchema>;

const extractApiStepSchema = z.object({
  ...stepBase,
  type: z.literal("extractApi"),
  outputKey: outputKeySchema,
  request: apiRequestSchema,
  match: apiMatchSchema,
  path: z.array(pathSegmentSchema).max(30).default([]),
  shape: z.enum(["list", "object", "value"]).default("list"),
  keySource: z.enum(["response", "label"]).default("response"),
  flatten: z.boolean().default(true),
  dropEmpty: z.boolean().default(true),
  joinKey: z.string().max(120).optional(),
  fields: z.array(apiFieldSchema).max(200).default([]),
  limit: z.number().int().positive().max(2000).default(500),
  container: selectorsSchema.optional(),
  fallback: extractFieldSchema.optional(),
  /**
   * Canonical output shape resolved when the first response was captured.
   * Every run reuses it so key names, ordering and types stay stable.
   */
  outputSchema: normalizePlanSchema.optional(),
  /**
   * Replays the request with an incrementing query parameter (page/offset/...)
   * and accumulates rows until a page returns nothing new.
   */
  pagination: z
    .object({
      param: z.string().max(40).default("page"),
      start: z.number().int().min(0).max(1_000_000).default(1),
      maxPages: z.number().int().min(1).max(200).default(50),
    })
    .optional(),
  filter: extractionFilterSchema.optional(),
});
export type ExtractApiStep = z.infer<typeof extractApiStepSchema>;

const screenshotStepSchema = z.object({
  ...stepBase,
  type: z.literal("screenshot"),
  name: z
    .string()
    .min(1, "Screenshot name is required")
    .regex(/^[a-zA-Z0-9._-]+$/, "Screenshot name may only contain letters, numbers, dot, dash, underscore"),
  fullPage: z.boolean().default(false),
});

const assertStepSchema = z
  .object({
    ...stepBase,
    type: z.literal("assert"),
    kind: z.enum(["visible", "text", "url"]),
    selectors: selectorsSchema.optional(),
    value: z.string().optional(),
  })
  .superRefine((step, ctx) => {
    if (step.kind === "visible" && !step.selectors) {
      ctx.addIssue({ code: "custom", path: ["selectors"], message: "Visible assertions require selectors" });
    }
    if (step.kind === "text") {
      if (!step.selectors) {
        ctx.addIssue({ code: "custom", path: ["selectors"], message: "Text assertions require selectors" });
      }
      if (step.value === undefined) {
        ctx.addIssue({ code: "custom", path: ["value"], message: "Text assertions require a value" });
      }
    }
    if (step.kind === "url" && step.value === undefined) {
      ctx.addIssue({ code: "custom", path: ["value"], message: "URL assertions require a value" });
    }
  });

const intentStepSchema = z.object({
  ...stepBase,
  type: z.literal("intent"),
  intent: intentSpecSchema,
  outputKey: outputKeySchema.optional(),
});

const goalStepSchema = z.object({
  ...stepBase,
  type: z.literal("goal"),
  goal: z.string().min(1).max(2000),
  outputKey: outputKeySchema.optional(),
});

export const stepSchema = z.discriminatedUnion("type", [
  gotoStepSchema,
  clickStepSchema,
  fillStepSchema,
  selectStepSchema,
  checkStepSchema,
  uploadStepSchema,
  pressStepSchema,
  waitStepSchema,
  extractStepSchema,
  extractStructuredStepSchema,
  extractApiStepSchema,
  screenshotStepSchema,
  assertStepSchema,
  intentStepSchema,
  goalStepSchema,
]);
export type Step = z.infer<typeof stepSchema>;
export type StepType = Step["type"];

/**
 * Effective criticality for a step. New recordings always set `criticality`,
 * but older definitions and clicks recorded before this field existed still
 * degrade safely: clicks and presses become skippable instead of failing.
 */
export function stepCriticality(step: Step): Criticality {
  if (step.criticality) return step.criticality;
  if (step.optional) return "optional";
  if (step.type === "screenshot" || step.type === "wait") return "optional";
  if (step.type === "click" || step.type === "press") return "preferred";
  return "required";
}

export function isSkippableStep(step: Step): boolean {
  return stepCriticality(step) !== "required";
}

export const resilienceSchema = z.object({
  autoDismiss: z.boolean().default(true),
  allowContinue: z.boolean().default(true),
  allowAcceptConsent: z.boolean().default(false),
});
export type ResilienceSettings = z.infer<typeof resilienceSchema>;

export const settingsSchema = z.object({
  viewport: z
    .object({ width: z.number().int().positive(), height: z.number().int().positive() })
    .optional(),
  userAgent: z.string().optional(),
  locale: z.string().optional(),
  timezone: z.string().optional(),
  stepTimeoutMs: timeoutMsSchema.default(15000),
  runTimeoutMs: timeoutMsSchema.default(300000),
  allowHumanHelp: z.boolean().default(true),
  resilience: resilienceSchema.optional(),
});
export type Settings = z.infer<typeof settingsSchema>;

export function resilienceSettings(settings: Settings): ResilienceSettings {
  return resilienceSchema.parse(settings.resilience ?? {});
}

function checkExtractFieldKeys(
  fields: ExtractField[],
  path: (string | number)[],
  ctx: z.RefinementCtx,
): void {
  const keys = new Set<string>();
  fields.forEach((field, index) => {
    if (keys.has(field.key)) {
      ctx.addIssue({
        code: "custom",
        path: [...path, index, "key"],
        message: `Duplicate output field key "${field.key}"`,
      });
    }
    keys.add(field.key);
    if (field.kind !== "value") {
      checkExtractFieldKeys(field.fields, [...path, index, "fields"], ctx);
    }
  });
}

export const automationDefinitionSchema = z
  .object({
    version: z.number().int().positive(),
    startUrl: httpUrlSchema,
    /** Plain-language goal, authored by the AI and editable by the user. */
    intent: z.string().max(4000).optional(),
    /** When pending, the next run is an AI review pass that the pilot watches closely. */
    aiReview: z.object({ pending: z.boolean().default(false) }).optional(),
    fields: z.array(fieldSchema).default([]),
    steps: z.array(stepSchema),
    settings: settingsSchema.default({
    stepTimeoutMs: 15000,
    runTimeoutMs: 300000,
    allowHumanHelp: true,
  }),
  })
  .superRefine((definition, ctx) => {
    const fieldKeys = new Set<string>();
    definition.fields.forEach((field, index) => {
      if (fieldKeys.has(field.key)) {
        ctx.addIssue({
          code: "custom",
          path: ["fields", index, "key"],
          message: `Duplicate field key "${field.key}"`,
        });
      }
      fieldKeys.add(field.key);
    });

    const stepIds = new Set<string>();
    const outputKeys = new Set<string>();
    definition.steps.forEach((step, index) => {
      if (stepIds.has(step.id)) {
        ctx.addIssue({
          code: "custom",
          path: ["steps", index, "id"],
          message: `Duplicate step id "${step.id}"`,
        });
      }
      stepIds.add(step.id);

      if (step.type === "extract") {
        if (outputKeys.has(step.outputKey)) {
          ctx.addIssue({
            code: "custom",
            path: ["steps", index, "outputKey"],
            message: `Duplicate output key "${step.outputKey}"`,
          });
        }
        outputKeys.add(step.outputKey);
      }

      if (step.type === "extractStructured") {
        if (outputKeys.has(step.root.key)) {
          ctx.addIssue({
            code: "custom",
            path: ["steps", index, "root", "key"],
            message: `Duplicate output key "${step.root.key}"`,
          });
        }
        outputKeys.add(step.root.key);
        if (step.root.kind !== "value") {
          checkExtractFieldKeys(step.root.fields, ["steps", index, "root", "fields"], ctx);
        }
      }

      if (step.type === "extractApi") {
        if (outputKeys.has(step.outputKey)) {
          ctx.addIssue({
            code: "custom",
            path: ["steps", index, "outputKey"],
            message: `Duplicate output key "${step.outputKey}"`,
          });
        }
        outputKeys.add(step.outputKey);
        const fieldKeys = new Set<string>();
        step.fields.forEach((field, fieldIndex) => {
          if (fieldKeys.has(field.key)) {
            ctx.addIssue({
              code: "custom",
              path: ["steps", index, "fields", fieldIndex, "key"],
              message: `Duplicate output field key "${field.key}"`,
            });
          }
          fieldKeys.add(field.key);
        });
      }
    });
  });

export type AutomationDefinition = z.infer<typeof automationDefinitionSchema>;
export type StepSettings = Settings;

export class DefinitionError extends Error {
  readonly issues: string[];

  constructor(issues: string[]) {
    super(`Invalid automation definition:\n${issues.map((issue) => `- ${issue}`).join("\n")}`);
    this.name = "DefinitionError";
    this.issues = issues;
  }
}

function formatIssues(error: z.ZodError): string[] {
  return error.issues.map((issue) => {
    const path = issue.path.reduce<string>((acc, part) => {
      if (typeof part === "number") return `${acc}[${part}]`;
      return acc ? `${acc}.${String(part)}` : String(part);
    }, "");
    return path ? `${path}: ${issue.message}` : issue.message;
  });
}

export function parseDefinition(input: unknown): AutomationDefinition {
  let value = input;
  if (typeof input === "string") {
    try {
      value = JSON.parse(input);
    } catch (error) {
      const message = error instanceof Error ? error.message : "unknown parse error";
      throw new DefinitionError([`Invalid JSON: ${message}`]);
    }
  }

  const result = automationDefinitionSchema.safeParse(value);
  if (!result.success) {
    throw new DefinitionError(formatIssues(result.error));
  }
  return result.data;
}

export type FieldReferenceIssue = { stepId: string; message: string };

export function validateFieldReferences(definition: AutomationDefinition): FieldReferenceIssue[] {
  const fieldKeys = new Set(definition.fields.map((field) => field.key));
  const issues: FieldReferenceIssue[] = [];

  for (const step of definition.steps) {
    if (step.type === "fill" && step.value.mode === "field" && !fieldKeys.has(step.value.key)) {
      issues.push({
        stepId: step.id,
        message: `Step "${step.id}" references missing field "${step.value.key}"`,
      });
    }
    if (step.type === "select") {
      const key = valueFieldKey(step.value);
      if (key && !fieldKeys.has(key)) {
        issues.push({
          stepId: step.id,
          message: `Step "${step.id}" references missing field "${key}"`,
        });
      }
    }
    if (step.type === "check") {
      const key = valueFieldKey(step.checked);
      if (key && !fieldKeys.has(key)) {
        issues.push({
          stepId: step.id,
          message: `Step "${step.id}" references missing field "${key}"`,
        });
      }
    }
    if (step.type === "upload" && !fieldKeys.has(step.fieldKey)) {
      issues.push({
        stepId: step.id,
        message: `Step "${step.id}" references missing field "${step.fieldKey}"`,
      });
    }
  }

  return issues;
}

export function findStepById(steps: Step[], stepId: string): Step | undefined {
  return steps.find((step) => step.id === stepId);
}

export function updateStepById(steps: Step[], stepId: string, update: (step: Step) => Step): Step[] {
  return steps.map((step) => (step.id === stepId ? update(step) : step));
}

export function walkSteps(steps: Step[], visit: (step: Step) => void): void {
  for (const step of steps) visit(step);
}
