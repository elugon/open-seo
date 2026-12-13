import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { loadLocalSummary } from "@/server/features/local-seo/services/localSummary";
import { localTrackerIdSchema } from "@/types/schemas/local-seo";
import { requireProjectReadContext } from "./middleware";

export const getLocalSummary = createServerFn({ method: "POST" })
  .middleware(requireProjectReadContext)
  .validator(
    localTrackerIdSchema.extend({
      checkId: z.uuid().optional(),
      compareCheckId: z.uuid().nullish(),
    }),
  )
  .handler(({ data, context }) =>
    loadLocalSummary({ ...data, projectId: context.projectId }),
  );
