import { z } from "zod";
import { selectorSchema } from "./selectors";

export const columnTypeSchema = z.enum([
  "string",
  "number",
  "currency",
  "date",
  "boolean",
  "status",
  "url",
]);
export type ColumnType = z.infer<typeof columnTypeSchema>;

export const intentColumnSchema = z.object({
  name: z.string().min(1).max(120),
  type: columnTypeSchema.default("string"),
});
export type IntentColumn = z.infer<typeof intentColumnSchema>;

export const filterOpSchema = z.enum([
  "equals",
  "not_equals",
  "contains",
  "gt",
  "lt",
  "between",
  "in",
  "regex",
]);
export type FilterOp = z.infer<typeof filterOpSchema>;

export const intentFilterSchema = z.object({
  field: z.string().min(1).max(120),
  op: filterOpSchema,
  value: z.union([z.string(), z.number(), z.boolean(), z.array(z.union([z.string(), z.number()]))]),
});
export type IntentFilter = z.infer<typeof intentFilterSchema>;

export const intentSortSchema = z.object({
  field: z.string().min(1).max(120),
  direction: z.enum(["asc", "desc"]),
});
export type IntentSort = z.infer<typeof intentSortSchema>;

export const paginationSchema = z.object({
  mode: z.enum(["next_button", "infinite", "none"]).default("none"),
  max_pages: z.number().int().min(1).max(50).default(1),
});
export type IntentPagination = z.infer<typeof paginationSchema>;

const sourceSchema = z.object({
  selectors: z.array(selectorSchema).min(1),
  alternates: z.array(selectorSchema).default([]),
});
export type IntentSource = z.infer<typeof sourceSchema>;

const fetchBase = {
  source: sourceSchema,
  columns: z.array(intentColumnSchema).default([]),
  filters: z.array(intentFilterSchema).default([]),
  sort: intentSortSchema.optional(),
  limit: z.number().int().min(1).max(2000).default(100),
  pagination: paginationSchema.default({ mode: "none", max_pages: 1 }),
  output_schema: z.record(z.string(), z.unknown()).default({}),
};

export const navigateLoginSchema = z.object({
  type: z.literal("navigate_login"),
  credentialsRef: z.array(z.string().min(1)).min(1).max(10),
});

export const clickFlowSchema = z.object({
  type: z.literal("click_flow"),
  steps: z.array(selectorSchema).min(1).max(50),
  targetState: z.string().max(200).default(""),
});

export const uploadIntentSchema = z.object({
  type: z.literal("upload"),
  target: z.array(selectorSchema).min(1),
  fileRef: z.string().min(1).max(200),
});

export const fetchDataSchema = z.object({
  type: z.literal("fetch_data"),
  ...fetchBase,
});

export const fetchLatestSchema = z.object({
  type: z.literal("fetch_latest"),
  ...fetchBase,
});

export const fetchFilteredSchema = z.object({
  type: z.literal("fetch_filtered"),
  ...fetchBase,
});

export const downloadIntentSchema = z.object({
  type: z.literal("download"),
  target: z.array(selectorSchema).min(1),
  allowed: z.boolean().default(false),
});

export const verifyIntentSchema = z.object({
  type: z.literal("verify"),
  kind: z.enum(["text", "element", "url"]),
  value: z.string().min(1).max(2000),
  selectors: z.array(selectorSchema).optional(),
});

export const intentSpecSchema = z.discriminatedUnion("type", [
  navigateLoginSchema,
  clickFlowSchema,
  uploadIntentSchema,
  fetchDataSchema,
  fetchLatestSchema,
  fetchFilteredSchema,
  downloadIntentSchema,
  verifyIntentSchema,
]);
export type IntentSpec = z.infer<typeof intentSpecSchema>;

export type FetchIntent = Extract<IntentSpec, { type: "fetch_data" | "fetch_latest" | "fetch_filtered" }>;

export function isFetchIntent(intent: IntentSpec): intent is FetchIntent {
  return intent.type === "fetch_data" || intent.type === "fetch_latest" || intent.type === "fetch_filtered";
}