import {
  computeNextCheckAt,
  scheduledChecksPerMonth,
  scheduleLabel,
  scheduleTimeInUtc,
} from "./rank-tracking";
import type { RankCheckScheduleTime } from "@/types/schemas/rank-tracking";

export const THREE_TIMES_MONTHLY = "three_times_monthly";
export const AI_SCHEDULE_INTERVALS = [
  "daily",
  "weekly",
  "monthly",
  THREE_TIMES_MONTHLY,
] as const;
export type AiScheduleInterval = (typeof AI_SCHEDULE_INTERVALS)[number];
export const THREE_TIMES_MONTHLY_DAYS = [1, 11, 21] as const;

export function aiScheduleLabel(interval: AiScheduleInterval) {
  return interval === THREE_TIMES_MONTHLY
    ? "Three times a month"
    : scheduleLabel(interval);
}

export function aiScheduledChecksPerMonth(interval: AiScheduleInterval) {
  return interval === THREE_TIMES_MONTHLY
    ? THREE_TIMES_MONTHLY_DAYS.length
    : scheduledChecksPerMonth(interval);
}

export function computeNextAiCheckAt(
  interval: AiScheduleInterval,
  previousNextCheckAt?: string | null,
  chosenTime?: RankCheckScheduleTime,
): string {
  if (interval !== THREE_TIMES_MONTHLY)
    return computeNextCheckAt(interval, previousNextCheckAt, chosenTime);

  const now = Date.now();
  const anchor = previousNextCheckAt ? new Date(previousNextCheckAt) : null;
  const time = chosenTime && scheduleTimeInUtc(chosenTime, now);
  const hour =
    anchor?.getUTCHours() ?? time?.hour ?? 4 + Math.floor(Math.random() * 6);
  const minute =
    anchor?.getUTCMinutes() ?? time?.minute ?? Math.floor(Math.random() * 60);
  const after = Math.max(now, anchor?.getTime() ?? now);
  const date = new Date(after);
  const year = date.getUTCFullYear();
  const month = date.getUTCMonth();
  for (const day of THREE_TIMES_MONTHLY_DAYS) {
    const candidate = Date.UTC(year, month, day, hour, minute);
    if (candidate > after) return new Date(candidate).toISOString();
  }
  return new Date(
    Date.UTC(year, month + 1, THREE_TIMES_MONTHLY_DAYS[0], hour, minute),
  ).toISOString();
}
