import { scheduleTimeInUtc } from "./rank-tracking";

export function localScheduleDate(iso: string, timeZone: string) {
  return new Intl.DateTimeFormat("sv-SE", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date(iso));
}

export function localScheduleDay(date: string, days: number) {
  const value = new Date(date + "T00:00:00Z");
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
}

// Both sides of a clock change may generate candidates. Choose the first
// matching instant on a fold and shift forward across a missing local hour.
export function localScheduleInstant(
  date: string,
  localTime: string,
  timeZone: string,
) {
  const [hour, minute] = localTime.split(":").map(Number);
  const day = Date.parse(date + "T00:00:00Z");
  function candidate(at: number) {
    const utc = scheduleTimeInUtc({ hour, minute, timeZone }, at);
    return day + ((utc.dayShift * 24 + utc.hour) * 60 + utc.minute) * 60_000;
  }
  const first = candidate(day - 86_400_000);
  const second = candidate(day + 86_400_000);
  const earlier = Math.min(first, second);
  return new Date(
    candidate(earlier) === earlier ? earlier : Math.max(first, second),
  ).toISOString();
}

export function nextLocalCheckAt(
  scheduledFor: string,
  localTime: string,
  timeZone: string,
  now: string,
) {
  let day = localScheduleDate(scheduledFor, timeZone);
  const today = localScheduleDate(now, timeZone);
  // A delayed cron can still run today's slot, but never buy older ones.
  do {
    day = localScheduleDay(day, 14);
  } while (day < today);
  return localScheduleInstant(day, localTime, timeZone);
}
