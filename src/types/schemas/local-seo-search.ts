import { z } from "zod";

export const localSeoSearchSchema = z.object({
  view: z
    .enum(["map", "history", "competitors", "profile", "activity"])
    .optional()
    .catch(undefined),
  keyword: z.uuid().optional(),
  scan: z.uuid().optional(),
  compare: z.uuid().optional(),
  point: z.uuid().optional(),
});
export type LocalSeoSearch = z.infer<typeof localSeoSearchSchema>;
