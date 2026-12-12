import type { z } from "zod";
import type { localScheduleSchema } from "@/types/schemas/local-schedule";
import { AppError } from "@/server/lib/errors";
import { localScheduleInstant } from "@/shared/local-schedule";
import { LocalScheduleRepository as repo } from "../repositories/LocalScheduleRepository";
import { LocalSeoService } from "./LocalSeoService";
import { canAdminLocalSchedule } from "./localPermissions";

type Admin = Parameters<typeof canAdminLocalSchedule>[0];

function authorize(context: Admin) {
  if (!canAdminLocalSchedule(context)) throw new AppError("FORBIDDEN");
}

async function get(context: Admin, projectId: string, trackerId: string) {
  authorize(context);
  const schedule = await repo.get(projectId, trackerId);
  if (!schedule) return null;
  const { timeZone, localTime, maxCostCredits, nextCheckAt, lastSkipReason } =
    schedule;
  return { timeZone, localTime, maxCostCredits, nextCheckAt, lastSkipReason };
}

async function update(
  context: Admin,
  { projectId, trackerId, schedule }: z.infer<typeof localScheduleSchema>,
) {
  authorize(context);
  if (!schedule) return repo.pause(projectId, trackerId);
  const { firstDate, localTime, timeZone, maxCostCredits } = schedule;
  const nextCheckAt = localScheduleInstant(firstDate, localTime, timeZone);
  const { tracker, estimate } = await LocalSeoService.getTracker(
    projectId,
    trackerId,
  );
  if (
    tracker.archivedAt ||
    !estimate.searches ||
    estimate.costCredits > maxCostCredits ||
    nextCheckAt <= new Date().toISOString()
  )
    throw new AppError("VALIDATION_ERROR");
  await repo.save({
    trackerId,
    timeZone,
    localTime,
    maxCostCredits,
    nextCheckAt,
  });
}

export const LocalScheduleService = { get, update };
