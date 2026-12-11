import { createServerFn } from "@tanstack/react-start";
import { LocalProfileService } from "@/server/features/local-seo/services/LocalProfileService";
import { requireProjectContext, requireProjectReadContext } from "./middleware";
import { localTrackerIdSchema } from "@/types/schemas/local-seo";
import {
  addLocalActivitySchema,
  localProfileHistorySchema,
  shareLocalActivitySchema,
} from "@/types/schemas/local-profile";

export const getLocalProfiles = createServerFn({ method: "POST" })
  .middleware(requireProjectReadContext)
  .validator(localProfileHistorySchema)
  .handler(({ data, context }) =>
    LocalProfileService.history({ ...data, projectId: context.projectId }),
  );

export const getLocalActivity = createServerFn({ method: "POST" })
  .middleware(requireProjectReadContext)
  .validator(localTrackerIdSchema)
  .handler(({ data, context }) =>
    LocalProfileService.listActivity(
      context.projectId,
      data.trackerId,
      context.projectAccessRole === "viewer",
    ),
  );

export const addLocalActivity = createServerFn({ method: "POST" })
  .middleware(requireProjectContext)
  .validator(addLocalActivitySchema)
  .handler(({ data, context }) =>
    LocalProfileService.addActivity(
      { ...data, projectId: context.projectId },
      context.userId,
    ),
  );

export const shareLocalActivity = createServerFn({ method: "POST" })
  .middleware(requireProjectContext)
  .validator(shareLocalActivitySchema)
  .handler(({ data, context }) =>
    LocalProfileService.shareActivity({
      ...data,
      projectId: context.projectId,
    }),
  );
