import { AppError } from "@/server/lib/errors";
import { LocalScanStatus } from "@/shared/local-seo";
import { localScheduleDate } from "@/shared/local-schedule";
import { buildLocalSummary } from "@/shared/local-summary";
import { LocalSeoRepository } from "../repositories/LocalSeoRepository";
import {
  summaryCheck,
  summaryLeaders,
  summaryPoints,
} from "../repositories/localSummary";
import { LocalProfileRepository } from "../repositories/LocalProfileRepository";

type Input = {
  projectId: string;
  trackerId: string;
  checkId?: string;
  compareCheckId?: string | null;
};

export async function loadLocalSummary(input: Input) {
  const { projectId, trackerId, checkId, compareCheckId } = input;
  const [office, current] = await Promise.all([
    LocalSeoRepository.getTracker(projectId, trackerId),
    summaryCheck(input, checkId),
  ]);
  if (!office || (!current && checkId)) throw new AppError("NOT_FOUND");
  if (!current) return null;
  const { check, config, profile, nextCheckAt } = current;
  const provisional = check.status !== LocalScanStatus.Completed;
  const previous =
    provisional || compareCheckId === null
      ? undefined
      : await summaryCheck(input, compareCheckId, check.createdAt);
  if (compareCheckId && !previous) throw new AppError("NOT_FOUND");
  const [rows, leaders, offices, activity] = await Promise.all([
    summaryPoints(input, previous ? [check.id, previous.check.id] : [check.id]),
    summaryLeaders(input, check.id),
    LocalSeoRepository.listOffices(projectId),
    LocalProfileRepository.summaryActivity(
      projectId,
      trackerId,
      localScheduleDate(check.createdAt, "Europe/Madrid"),
    ),
  ]);
  return {
    office: {
      id: office.id,
      title: office.title,
      alias: office.alias,
      address: office.address,
    },
    check,
    config,
    provisional,
    nextCheckAt,
    profile,
    activity,
    ...buildLocalSummary({
      trackerId,
      current,
      previous,
      rows,
      leaders,
      offices,
    }),
  };
}

export type LocalSummary = NonNullable<
  Awaited<ReturnType<typeof loadLocalSummary>>
>;
