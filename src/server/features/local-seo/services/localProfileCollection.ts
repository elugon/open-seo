import { z } from "zod";
import type { BillingCustomerContext } from "@/server/billing/subscription";
import { createDataforseoClient } from "@/server/lib/dataforseo";
import {
  businessIdentifierKeyword,
  formatBusinessDataCoordinate,
} from "@/server/lib/dataforseo/business-location";
import type { LocalTrackerRow } from "../repositories/LocalSeoRepository";
import { LocalProfileRepository } from "../repositories/LocalProfileRepository";

export function localProfileRequest(tracker: LocalTrackerRow) {
  return {
    keyword: businessIdentifierKeyword({
      cid: tracker.cid ?? undefined,
      placeId: tracker.placeId ?? undefined,
    }),
    locationCoordinate: formatBusinessDataCoordinate(tracker),
    languageCode: tracker.languageCode,
  };
}

const clock = z
  .object({
    hour: z.number().int().min(0).max(24),
    minute: z.number().int().min(0).max(59).nullish(),
  })
  .transform(
    ({ hour, minute }) =>
      `${String(hour).padStart(2, "0")}:${String(minute ?? 0).padStart(2, "0")}`,
  );
const periods = z
  .array(z.object({ open: clock, close: clock }))
  .max(24)
  .nullish()
  .catch(null);
const count = z.number().int().nonnegative().nullish();
const profileSchema = z.object({
  cid: z.string().nullish(),
  place_id: z.string().nullish(),
  rating: z
    .object({ value: z.number().min(0).max(5).nullish(), votes_count: count })
    .nullish(),
  rating_distribution: z.record(z.string(), count).nullish(),
  total_photos: count,
  phone: z.string().nullish(),
  url: z.string().nullish(),
  category: z.string().nullish(),
  additional_categories: z.array(z.string()).max(100).nullish(),
  work_time: z
    .object({
      work_hours: z
        .object({ timetable: z.record(z.string(), periods).nullish() })
        .nullish(),
    })
    .nullish(),
});
const weekdays = [
  "monday",
  "tuesday",
  "wednesday",
  "thursday",
  "friday",
  "saturday",
  "sunday",
];

function hoursFor(profile: z.infer<typeof profileSchema>) {
  const timetable = profile.work_time?.work_hours?.timetable;
  return weekdays.flatMap((day, weekday) => {
    const spans = timetable?.[day];
    if (!spans) return [];
    return Array.from({ length: Math.max(1, spans.length) }, (_, slot) => ({
      weekday,
      slot,
      opens: spans[slot]?.open ?? null,
      closes: spans[slot]?.close ?? null,
    }));
  });
}

// Independent of keyword count and of whether this business ranked on the grid.
export async function collectLocalProfile(
  checkId: string,
  tracker: LocalTrackerRow,
  customer: BillingCustomerContext,
) {
  const result = await createDataforseoClient(customer).business.myBusinessInfo(
    localProfileRequest(tracker),
  );
  const capturedAt = new Date().toISOString();
  const profile = profileSchema.nullable().parse(result);
  if (
    !profile ||
    !(
      (tracker.cid && profile.cid === tracker.cid) ||
      (tracker.placeId && profile.place_id === tracker.placeId)
    )
  ) {
    await LocalProfileRepository.saveProfile({
      checkId,
      capturedAt,
      status: "not_found",
    });
    return;
  }
  const distribution = profile.rating_distribution;
  await LocalProfileRepository.saveProfile(
    {
      checkId,
      capturedAt,
      status: "completed",
      category: profile.category,
      photos: profile.total_photos,
      rating: profile.rating?.value,
      reviews: profile.rating?.votes_count,
      phone: profile.phone,
      website: profile.url,
      oneStar: distribution?.["1"],
      twoStars: distribution?.["2"],
      threeStars: distribution?.["3"],
      fourStars: distribution?.["4"],
      fiveStars: distribution?.["5"],
    },
    [...new Set(profile.additional_categories)],
    hoursFor(profile),
  );
}

export async function failLocalProfile(checkId: string) {
  await LocalProfileRepository.saveProfile({
    checkId,
    status: "failed",
    capturedAt: new Date().toISOString(),
  });
}
