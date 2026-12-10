import { z } from "zod";

export const selectorSchema = z.object({
  kind: z.enum(["testid", "role", "label", "placeholder", "text", "css", "xpath"]),
  value: z.string().min(1, "Selector value is required"),
  name: z.string().optional(),
});
export type Selector = z.infer<typeof selectorSchema>;

export const selectorsSchema = z.array(selectorSchema).min(1, "At least one selector is required");