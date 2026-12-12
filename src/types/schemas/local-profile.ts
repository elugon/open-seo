import { z } from "zod";
import { localActivityCategories } from "@/shared/local-profile";
import { localTrackerIdSchema } from "./local-seo";

export const localProfileHistorySchema = localTrackerIdSchema.extend({
  before: z
    .object({ capturedAt: z.iso.datetime(), checkId: z.uuid() })
    .optional(),
});
export const addLocalActivitySchema = localTrackerIdSchema.extend({
  occurredOn: z.iso.date(),
  category: z.enum(localActivityCategories),
  description: z.string().trim().min(1).max(2000),
  shared: z.boolean().default(false),
});
export const shareLocalActivitySchema = localTrackerIdSchema.extend({
  activityId: z.uuid(),
  shared: z.boolean(),
});
