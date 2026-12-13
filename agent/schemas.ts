import { z } from "zod";

export const prunedElementSchema = z.object({
  index: z.number().int().positive(),
  path: z.string().min(1).max(2000),
  tag: z.string().max(40).default(""),
  role: z.string().max(40).default(""),
  name: z.string().max(200).default(""),
  text: z.string().max(300).default(""),
  type: z.string().max(40).default(""),
  disabled: z.boolean().default(false),
});

export const tableColumnSchema = z.object({
  name: z.string().max(120),
  type: z.enum(["string", "number", "currency", "date", "boolean", "status", "url"]),
});

export const tableInfoSchema = z.object({
  path: z.string().min(1).max(2000),
  bodySelector: z.string().max(500),
  headers: z.array(z.string().max(120)).max(50),
  columns: z.array(tableColumnSchema).max(50),
  sampleRows: z.array(z.array(z.string().max(200)).max(50)).max(20).default([]),
  rowCount: z.number().int().nonnegative(),
  sortableHeaders: z.array(z.string().max(120)).max(50).default([]),
  filterControls: z.array(z.string().max(120)).max(50).default([]),
  pagination: z.object({
    mode: z.enum(["next_button", "infinite", "none"]),
    nextPath: z.string().max(2000).optional(),
  }),
});

export const pruneResultSchema = z.object({
  url: z.string().max(4000),
  title: z.string().max(500),
  elements: z.array(prunedElementSchema).max(200),
  tables: z.array(tableInfoSchema).max(10),
  estimatedTokens: z.number().int().nonnegative().default(0),
});

export const agentHistorySchema = z.object({
  step: z.number().int().nonnegative(),
  action: z.enum(["click", "type", "select", "upload", "press", "hover", "wait", "scroll", "extract", "done", "fail"]),
  element: z.number().int().positive().optional(),
  layer: z.string().max(40),
  verified: z.boolean(),
  reason: z.string().max(300),
});

export const decideBodySchema = z.object({
  goal: z.string().min(1).max(2000),
  prune: pruneResultSchema,
  history: z.array(agentHistorySchema).max(20).default([]),
  sessionId: z.string().max(120).optional(),
});

export const networkSampleSchema = z.object({
  method: z.string().max(10).default("GET"),
  url: z.string().min(1).max(4000),
  status: z.number().int().optional(),
  body: z.unknown().optional(),
});

export const intentBodySchema = z.object({
  goal: z.string().min(1).max(2000),
  prune: pruneResultSchema,
  sessionId: z.string().max(120).optional(),
  /** Recorded steps, used only as context to infer the intent. */
  steps: z.array(z.unknown()).max(300).default([]),
  /** Sanitized network responses so the intent can prefer an API source. */
  network: z.array(networkSampleSchema).max(60).default([]),
});