import type { z } from "zod";
import type {
  addLocalActivitySchema,
  shareLocalActivitySchema,
} from "@/types/schemas/local-profile";
import { AppError } from "@/server/lib/errors";
import { LocalProfileRepository as repo } from "../repositories/LocalProfileRepository";
import { LocalSeoRepository } from "../repositories/LocalSeoRepository";

async function requireActiveOffice(projectId: string, trackerId: string) {
  const office = await LocalSeoRepository.getTracker(projectId, trackerId);
  if (!office || office.archivedAt) throw new AppError("NOT_FOUND");
}

async function addActivity(
  input: z.infer<typeof addLocalActivitySchema>,
  authorId: string,
) {
  const { projectId, ...activity } = input;
  await requireActiveOffice(projectId, input.trackerId);
  await repo.addActivity({
    ...activity,
    authorId,
    id: crypto.randomUUID(),
    createdAt: new Date().toISOString(),
  });
}

async function shareActivity(input: z.infer<typeof shareLocalActivitySchema>) {
  await requireActiveOffice(input.projectId, input.trackerId);
  const updated = await repo.shareActivity(input);
  if (!updated) throw new AppError("NOT_FOUND");
}

export const LocalProfileService = {
  latestProfiles: repo.latestProfiles,
  history: repo.history,
  listActivity: repo.listActivity,
  addActivity,
  shareActivity,
};
