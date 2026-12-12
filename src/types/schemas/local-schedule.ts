import { z } from "zod";
import { localTrackerIdSchema } from "./local-seo";
import { timeZoneSchema } from "./schedule-time";

export const localScheduleSchema = localTrackerIdSchema.extend({
  schedule: z
    .object({
      firstDate: z.iso.date(),
      localTime: z.iso.time({ precision: -1 }),
      timeZone: timeZoneSchema,
      maxCostCredits: z.number().int().positive().max(2147483647),
    })
    .nullable(),
});
