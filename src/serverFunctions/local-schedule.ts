import { createServerFn } from "@tanstack/react-start";
import { requireProjectAdminContext } from "./middleware";
import { LocalScheduleService } from "@/server/features/local-seo/services/LocalScheduleService";
import { localTrackerIdSchema } from "@/types/schemas/local-seo";
import { localScheduleSchema } from "@/types/schemas/local-schedule";

export const getLocalSchedule = createServerFn({ method: "POST" })
  .middleware(requireProjectAdminContext)
  .validator(localTrackerIdSchema)
  .handler(({ context, data }) =>
    LocalScheduleService.get(context, context.projectId, data.trackerId),
  );

export const updateLocalSchedule = createServerFn({ method: "POST" })
  .middleware(requireProjectAdminContext)
  .validator(localScheduleSchema)
  .handler(async ({ context, data }) => {
    await LocalScheduleService.update(context, {
      ...data,
      projectId: context.projectId,
    });
    return { saved: true };
  });
