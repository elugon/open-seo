import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { LocalReportService } from "@/server/features/local-seo/services/localReport";
import { localTrackerIdSchema } from "@/types/schemas/local-seo";
import { requireProjectContext, requireProjectReadContext } from "./middleware";

const selection = localTrackerIdSchema
  .extend({
    checkId: z.uuid(),
    compareCheckId: z.uuid().nullable(),
  })
  .strict();

export const previewLocalSeoReport = createServerFn({ method: "POST" })
  .middleware(requireProjectReadContext)
  .validator(selection)
  .handler(({ data, context }) =>
    LocalReportService.preview({ ...data, projectId: context.projectId }),
  );

export const createLocalSeoReport = createServerFn({ method: "POST" })
  .middleware(requireProjectContext)
  .validator(selection)
  .handler(({ data, context }) =>
    LocalReportService.create(
      { ...data, projectId: context.projectId },
      context,
    ),
  );
